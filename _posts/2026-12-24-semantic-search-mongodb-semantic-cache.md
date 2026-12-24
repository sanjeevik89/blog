---
title: "Semantic search on MongoDB Atlas, with a semantic cache that cuts LLM cost"
date: 2026-12-24 09:00:00 +0530
description: How we built semantic, keyword and hybrid search on MongoDB Atlas Vector Search for an enterprise platform's documentation, and put a guarded semantic cache in front of the LLM so repeated questions stop costing tokens.
tags: [AI, RAG, MongoDB, Semantic search, LLM]
---

Our platform-engineering program publishes a large documentation site: guides, a catalog of Terraform modules, and a governance rating for each module. Engineers asked the same things again and again, in slightly different words, and keyword search kept failing them. Searching for *"private networking for storage"* would not find a page titled *"Private endpoints"*.

We built one search service to fix that, and it now answers queries from three places: the docs site, an MCP server that AI assistants call, and a code-generation agent. This post walks through how it works: an event-driven pipeline that turns docs into vectors, semantic, keyword and hybrid search on MongoDB Atlas, LLM-generated answers, and the **semantic cache** that keeps repeated questions from paying for the LLM twice.

* TOC
{:toc}

## Architecture at a glance

<figure class="diagram">
{% include diagrams/semantic-search-architecture.svg %}
<figcaption>Ingestion (top) turns the docs export into enriched, embedded documents. The serverless API (bottom) serves search, answers and the cache from the same MongoDB Atlas cluster.</figcaption>
</figure>

There are two halves:

- **Ingestion** is event-driven. Every docs build drops a fresh export into Blob Storage, and Azure Functions enrich it, embed it and load it into MongoDB Atlas.
- **Querying** is a Python API on Azure Functions with four modes: `vector`, `fuzzy`, `hybrid` and `generate` (a retrieval-augmented answer).

MongoDB Atlas holds the documents, their vectors, the vector and full-text indexes, and the semantic cache. Having all of that in one store turned out to be one of the best decisions we made. We started on Redis with RediSearch, then moved to Atlas Vector Search, which let us filter on document metadata inside the same query and keep the cache next to the data it describes. Along the way we also rewrote the API from Go to Python.

## Ingestion: turning docs into vectors

### One export, one job

The docs build emits a single `content.json`, with one record per page: URL, title, body, category, governance rating and last-modified time. Uploading it starts the pipeline:

1. A **blob trigger** creates a job whose ID is the SHA-256 of the file. Uploading the same content twice is a no-op, and a re-run skips batches that already finished.
2. The job **fans out** over a queue in batches of 80 documents, so enrichment and embedding run in parallel within the model's rate limits.
3. A **finalizer** writes the output only if its job is still the newest one. A slow run can't overwrite a newer one.
4. A second function loads the result into MongoDB, upserting each page by URL.

### Enrichment: helping the embeddings

Raw docs pages are written for humans skimming a page, not for retrieval. So before embedding, a small GPT model reads each page and returns structured JSON (low temperature, JSON-schema output):

- a **3–5 line summary**, and
- **synonyms** at one-, two- and three-word granularity, so *"VNet"*, *"virtual network"* and *"private network"* land near each other.

A rule-based classifier adds a cloud provider label (AWS, Azure, GCP or other). It's cheap, deterministic, and far more reliable than asking the model.

### Two vectors per page

Each page gets two embeddings from `text-embedding-3-small` (1,536 dimensions), batched 400 inputs per call:

| Field | Built from | Used for |
| --- | --- | --- |
| `embeddings` | page content plus extracted patterns | default semantic search over page content |
| `metadata.embeddings` | LLM summary, synonyms and provider | search over the enriched metadata, with governance filtering |

We keep **one record per page** rather than splitting pages into chunks, because a search result should be a page someone can open. Pages longer than the embedding input budget are split into pieces of at most 8,000 characters, each piece is embedded, and the vectors are averaged, weighted by token count, into a single vector. It's simple, and it keeps results page-shaped. The trade-off is that a very long page with one relevant paragraph gets diluted. We discuss that under [Lessons learned](#lessons-learned).

### Never let a stale run win

Retrieval quality degrades silently when the embedding side changes. If one service embeds with a different model, or a different text template, from another, the vectors stop being comparable, and nothing errors. So we pin an **embedding contract**: model name, deployment name, dimensions and a versioned text template. The writer refuses to embed if the deployment doesn't match, and readers fail closed on a mismatch.

For the module-profile index, publishing is also fail-closed. Every document carries the version of the export it came from, and writes only replace older versions:

```python
ReplaceOne(
    {"csp": doc["csp"], "module_id": doc["module_id"], "profile": doc["profile"],
     "index_version": {"$lt": index_version}},
    doc,
    upsert=True,
)
```

A unique index on `(csp, module_id, profile)` makes the trick work. If a newer version is already stored, the filter matches nothing, the upsert attempts an insert, and the unique index rejects it. A late, stale run can't clobber fresh data, and an export with missing or invalid fields aborts the publish and leaves the last good set in place.

## Indexes in MongoDB Atlas

Vector indexes are ordinary Atlas Search indexes of type `vectorSearch`. Ours use cosine similarity, and declare the fields we want to pre-filter on:

```js
db.knowledge_objects.createSearchIndex("embeddings_vector_index", "vectorSearch", {
  fields: [
    { type: "vector", path: "embeddings", numDimensions: 1536, similarity: "cosine" },
    { type: "filter", path: "governance_rating" }
  ]
});

// The semantic cache gets its own vector index on the question embeddings.
db.summaries.createSearchIndex("summaries_vector_index", "vectorSearch", {
  fields: [
    { type: "vector", path: "embeddings", numDimensions: 1536, similarity: "cosine" }
  ]
});
```

Declaring `governance_rating` as a filter field lets the query drop modules rated *Discouraged* or *Unacceptable* inside the vector search itself, rather than over-fetching and filtering in Python.

## Querying: vector, fuzzy and hybrid

### Vector search

A query is embedded once, and then:

```python
candidates = min(50, limit * 10)

pipeline = [
    {"$vectorSearch": {
        "index": "embeddings_vector_index",
        "path": "embeddings",
        "queryVector": query_vector,
        "numCandidates": candidates * 10,   # wide ANN search...
        "limit": candidates,                # ...then keep the best
        "filter": {"governance_rating": {"$nin": ["Discouraged", "Unacceptable"]}},
    }},
    {"$addFields": {"score": {"$meta": "vectorSearchScore"}}},
    {"$match": {"score": {"$gte": 0.50}}},  # drop weak matches entirely
]
```

Setting `numCandidates` to about ten times `limit` is MongoDB's own rule of thumb for approximate-nearest-neighbour recall. The score floor matters just as much: returning nothing beats returning five confident-looking irrelevant pages. Results are then re-ranked in Python, taking the governance rating into account.

### Fuzzy search

Vectors are poor at exact identifiers. A module name, an acronym or an error code has little "meaning" to embed. So `fuzzy` mode tokenises the query (at most six tokens, stop words removed) and scores pages on similarity, title coverage and URL coverage, with a bonus for exact phrases.

### Hybrid search

`hybrid` runs both and blends the scores, merging results by URL:

```python
score = 0.7 * vector_score + 0.3 * keyword_score
```

A weighted blend is easy to reason about, but it assumes the two scores are on comparable scales. They aren't really, so the weights need tuning against real queries.

### Reciprocal-rank fusion for catalog search

For searching module profiles (*"which module should I use for X?"*), we went further: a `$vectorSearch` branch and an Atlas `$search` text branch, fused with **reciprocal-rank fusion (RRF)**. RRF ignores raw scores and uses only each result's rank in each branch, so there is nothing to calibrate:

```python
K = 60  # the constant from the original RRF paper; dampens the top ranks

def rrf_score(ranks: dict[str, int], weights: dict[str, float]) -> float:
    """ranks maps each branch a result appeared in to its 1-based rank there."""
    raw = sum(weights[branch] / (K + rank) for branch, rank in ranks.items())
    best = sum(w / (K + 1) for w in weights.values())  # rank 1 in every branch
    return raw / best                                   # normalised to 0..1
```

A small bonus for the governance rating breaks ties, and an exact match on a module name or acronym always wins. Both branches share one embedding call per request. The endpoint also returns a `Server-Timing` header (`embed`, `search`, `total`) and a dependency-specific `503` (`index`, `embedding` or `config`), so a failure says *what* broke.

MongoDB can now do this fusion server-side: the `$rankFusion` stage (generally available since mid-2026, on MongoDB 8.0 or later) runs RRF over several ranked pipelines, with optional per-pipeline weights. We fuse in application code, which gives us exact-match overrides and governance tie-breaks in one place.

## Generating answers

`generate` is classic retrieval-augmented generation:

1. Embed the question.
2. **Check the semantic cache** (next section).
3. On a miss, retrieve the top ten pages with vector search.
4. Send the question plus those pages to the chat model, with a system prompt that tells it to answer from the provided context, and to say it lacks enough information when there isn't any.
5. Return the answer together with the URLs of the pages it was given, as sources.

Steps 3 and 4 are where the money goes. Ten documentation pages can easily add more than 10,000 input tokens to a single request, before the model writes a word. The embedding in step 1 costs a few dozen tokens on a model that is far cheaper per token.

## The semantic cache

A normal cache keys on the exact request, so *"How do I enable private endpoints for storage?"* and *"how to turn on private endpoints for a storage account"* are two misses. A **semantic cache** keys on *meaning*: embed the question, and if a stored question is close enough, return its stored answer.

<figure class="diagram">
{% include diagrams/semantic-cache-flow.svg %}
<figcaption>The question is embedded once. A hit returns the stored answer; a miss pays for retrieval and generation, then saves the result.</figcaption>
</figure>

### Storage

The cache is just another MongoDB collection, `summaries`, with a vector index on the question embedding. Each entry looks like this (values are illustrative):

```json
{
  "query": "how do i enable private endpoints for a storage account",
  "embeddings": [0.0123, -0.0456, "... 1,536 floats ..."],
  "summary": "To enable private endpoints for a storage account ...",
  "sources": ["https://docs.example.com/modules/storage-account/"],
  "created_at": "2026-11-02T10:14:07Z",
  "usage_count": 12,
  "last_used_at": "2026-12-18T08:41:55Z",
  "summary_metrics": { "like_count": 3, "dislike_count": 0 }
}
```

Keeping the cache in the same cluster means no extra infrastructure, the same backup and access controls, and one query language for both.

If you use LangChain, you don't have to write this yourself: the `langchain-mongodb` package ships a [`MongoDBAtlasSemanticCache`](https://www.mongodb.com/docs/atlas/ai-integrations/langchain/memory-semantic-cache/) that stores prompts and responses in Atlas and matches them with Vector Search above a `similarity_threshold`. Ours is hand-written, which made it easy to add the guards described below.

### Lookup

The lookup runs in two steps:

1. **Exact match**: a lowercased-text lookup. Identical questions are the cheapest possible hit.
2. **Semantic match**: a `$vectorSearch` over the cache, keeping only candidates above a high score threshold:

```python
pipeline = [
    {"$vectorSearch": {
        "index": "summaries_vector_index",
        "path": "embeddings",
        "queryVector": question_vector,   # the embedding we already computed
        "numCandidates": 5,
        "limit": 5,
    }},
    {"$addFields": {"score": {"$meta": "vectorSearchScore"}}},
    {"$match": {"score": {"$gte": 0.97}}},
]
```

The question is embedded **once**. The same vector is used for the cache lookup and, on a miss, for retrieval, so the cache adds no embedding cost.

### Guarding against false hits

The threshold alone isn't enough, and this is where semantic caches go wrong. Questions that differ by one critical word embed almost identically:

- *"How do I **grant** access to a key vault?"* vs *"How do I **revoke** access to a key vault?"*
- *"Private endpoints on **AWS**"* vs *"Private endpoints on **Azure**"*

Returning the cached answer to the wrong one is worse than a miss: it is confidently wrong, and it's fast, so nobody suspects it. So a candidate must also pass two cheap lexical guards:

```python
CACHE_MIN = 0.97             # Atlas vectorSearchScore floor
STRICT_MIN = 0.98            # above this, skip the keyword guard
KEYWORD_JACCARD_MIN = 0.85   # required keyword overlap below STRICT_MIN
PROVIDER_STRICT_MIN = 0.98   # bar when the questions name different clouds

def accept_hit(question: str, cached_question: str, score: float) -> bool:
    if score < CACHE_MIN:
        return False
    current, cached = keywords(question), keywords(cached_question)

    # "AWS" and "Azure" versions of a question embed very close together.
    p1, p2 = detect_provider(current), detect_provider(cached)
    if p1 and p2 and p1 != p2 and score < PROVIDER_STRICT_MIN:
        return False

    # Below the strict threshold, also demand heavy keyword overlap.
    if score < STRICT_MIN:
        overlap = len(current & cached) / (len(current | cached) or 1)
        if overlap < KEYWORD_JACCARD_MIN:
            return False
    return True
```

`keywords()` lowercases the text, splits it on non-alphanumeric characters, and drops stop words and tokens of two characters or fewer.

{: .callout}
**Know what your score means.** For cosine similarity, Atlas reports `vectorSearchScore` normalised to 0–1 as `(1 + cosine) / 2`. A threshold of 0.97 is therefore a raw cosine of about 0.94, not 0.97. Tune thresholds on the score you actually filter on.

On a hit, the API bumps `usage_count` and `last_used_at`, and the response carries `"cache": "hit"`. On a miss, the generated answer, its sources and the question embedding are written back for next time. Users can like or dislike any answer, and those ratings are stored on the cache entry.

### What it saves

The arithmetic is simple. A hit costs one embedding and two small database queries. A miss costs those, plus a vector search, plus a chat completion with thousands of context tokens. LLM spend on answers therefore falls roughly in line with the hit rate, and every hit also returns in milliseconds instead of seconds. Internal documentation is a good fit: many people ask variations of the same questions, which is exactly the workload a semantic cache is built for.

### What we haven't built yet

Being honest about the gaps:

- **No expiry or invalidation.** When a page changes, cached answers built from it don't. The fix is to stamp each entry with the content and index version it was built from (and the model and prompt version), and to treat a mismatch as a miss.
- **No hit-rate metrics.** We count uses per entry, but don't yet publish an aggregate hit rate or tokens saved. You can't tune what you don't measure.
- **Feedback doesn't evict.** A heavily disliked answer should leave the cache automatically.

If you build one, design versioning and invalidation in from day one. Retrofitting them is harder.

## Measuring quality

Tuning search by eyeballing a few queries is how you end up with a system that's great at the five queries you tried. We built evaluation into the repository:

- **A golden set for catalog search**: 38 queries across AWS, Azure and GCP, each with the module profile that should come back. A runner reports top-1 and top-3 accuracy overall and per cloud, plus p50/p95 latency taken from the `Server-Timing` header over repeated runs.
- **A RAG evaluation framework**, specified for the answer path: Hit@k, MRR and nDCG for retrieval, citation precision and hallucinated citations for answers, LLM-judged groundedness, and **semantic-cache false hits**. That last one uses deliberate near-miss pairs (*grant* vs *revoke*, *AWS* vs *Azure*) that must miss, and paraphrase pairs that should hit, with a target of zero false hits.

The point of a golden set isn't the absolute number. It's being able to change a threshold, an index or a model and know within minutes whether you made things better or worse.

## Lessons learned

1. **Put vectors where the data lives.** One store for documents, vectors, text indexes and the cache removed a whole class of sync problems, and let us filter on metadata inside the vector query.
2. **Pin your embedding contract.** Model, deployment, dimensions and text template are an API. Version them, and fail closed when they don't match.
3. **Enrichment is worth its cost.** A one-time LLM pass that writes summaries and synonyms at ingestion pays for itself in retrieval quality on every query afterwards.
4. **Page-level vectors are a trade-off.** They keep results page-shaped, but averaging dilutes long pages. Chunk-level retrieval, grouped back to pages, is our next step.
5. **Use hybrid search, and prefer rank fusion.** Vectors handle meaning; keywords handle names and acronyms. RRF combines them without calibrating scores.
6. **A semantic cache needs guards, not just a threshold.** Cheap lexical checks catch the near-misses that embeddings can't tell apart.
7. **Measure first.** A small golden set beats any amount of intuition.

## Further reading

- MongoDB: [Vector Search overview](https://www.mongodb.com/docs/vector-search/), the [`$vectorSearch` stage](https://www.mongodb.com/docs/vector-search/query/aggregation-stages/vector-search-stage/) (including how scores are normalised) and [how to index fields for vector search](https://www.mongodb.com/docs/vector-search/indexes/vector-search-type/)
- MongoDB: [hybrid search overview](https://www.mongodb.com/docs/vector-search/hybrid-search/hybrid-search-overview/) and the [`$rankFusion`](https://www.mongodb.com/docs/manual/reference/operator/aggregation/rankfusion/) stage
- MongoDB: [semantic caching with LangChain](https://www.mongodb.com/docs/atlas/ai-integrations/langchain/memory-semantic-cache/)
- Cormack, Clarke and Büttcher, [*Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods*](https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf) (SIGIR 2009)
