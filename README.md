# Sanjeevi Kumar — portfolio and blog

Source for [sanjeevik89.github.io/blog](https://sanjeevik89.github.io/blog/): a personal portfolio
(about, skills, projects, contact) with an engineering blog, built with
[Jekyll](https://jekyllrb.com/) and served by GitHub Pages straight from the `master` branch.

## Editing content

| What | Where |
| --- | --- |
| Name, tagline, bio, email, profile links, résumé link | `_config.yml` |
| Home page copy (hero and about text) | `index.html` |
| Headline numbers under the hero | `_data/highlights.yml` |
| "What I do" focus areas | `_data/focus.yml` |
| Skills | `_data/skills.yml` |
| Work experience (section hidden while empty) | `_data/experience.yml` |
| Education and certifications | `_data/education.yml` |
| Open-source projects | `_data/projects.yml` |
| Blog posts | `_posts/YYYY-MM-DD-slug.markdown` |
| Styles (light and dark themes) | `assets/css/main.css` |

A post needs only a little front matter:

```yaml
---
title: "A clear, specific title"
date: 2025-01-31 09:00:00 +0530
description: One or two sentences, shown in lists and search results.
image: /assets/img/cover.png   # optional cover and social-share image
image_alt: What the cover shows
tags: [Python, DevOps]
---
```

## Running locally

Requires Ruby 3.x and Bundler. The `github-pages` gem pins the same Jekyll and plugin versions as
the live site.

```sh
bundle install
bundle exec jekyll serve --livereload
```

Then open <http://localhost:4000/blog/>. The repository also has a dev container
(`.devcontainer/`) that works in GitHub Codespaces.

## What is included

- Responsive layout with a sticky header and mobile menu
- Light and dark themes that follow the system setting and remember a manual choice
- SEO and social-share metadata (`jekyll-seo-tag`), RSS feed (`jekyll-feed`) and sitemap
  (`jekyll-sitemap`), all supported by GitHub Pages
- Syntax highlighting with copy buttons, reading time, tag index and a custom 404 page
- No build step and no JavaScript framework: plain CSS and a small script

Icons are from [Font Awesome Free](https://fontawesome.com/license/free) (CC BY 4.0).
