---
title: "Everyday snippets: Linux, Docker, Python and PowerShell"
date: 2020-09-10 00:00:00 +0300
description: A grab bag of commands and scripts I keep coming back to, from finding syslog files and dumping MySQL in Docker to installing VS Code Server offline and fuzzy-matching files in Python.
tags: [Linux, Docker, Python, PowerShell, Snippets]
---

A running collection of small commands and scripts that have saved me time at work.

## Find where syslog writes its logs

As far as I know, syslog-ng and rsyslog (the default) are the only syslog daemons available on RHEL. You can check which process currently holds the log file open, or which daemon is installed (both can be installed at the same time):

```bash
lsof /var/log/messages /var/log/syslog 2>&1 | grep syslog
rpm -q rsyslog syslog-ng
pgrep -u root syslog | xargs ps -p
```

## Dump and restore MySQL running in Docker

Dump every database to a file on the host:

```bash
docker exec some-mysql sh -c 'exec mysqldump --all-databases -uroot -p"$MYSQL_ROOT_PASSWORD"' > /some/path/on/your/host/all-databases.sql
```

Restore the dump:

```bash
docker exec -i some-mysql sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD"' < /some/path/on/your/host/all-databases.sql
```

## Install VS Code Server manually for Remote SSH

When the remote machine cannot download VS Code Server itself, download the build that matches your VS Code client's commit ID, copy it across and unpack it:

```bash
commit_id=cd9ea6488829f560dc949a8b2fb789f3cdc05f5d

# Download URL: https://update.code.visualstudio.com/commit:${commit_id}/server-linux-x64/stable
curl -sSL "https://update.code.visualstudio.com/commit:${commit_id}/server-linux-x64/stable" -o vscode-server-linux-x64.tar.gz

mkdir -p ~/.vscode-server/bin/${commit_id}
# Assumes you uploaded vscode-server-linux-x64.tar.gz to /tmp
tar zxvf /tmp/vscode-server-linux-x64.tar.gz -C ~/.vscode-server/bin/${commit_id} --strip 1
touch ~/.vscode-server/bin/${commit_id}/0
```

## Fuzzy-compare two files with fuzzywuzzy

Prints every pair of lines from two CSV files that are more than 70% similar:

```python
from fuzzywuzzy import fuzz
import codecs

with codecs.open("7750_sort_uniq.csv", "r", encoding="utf-8", errors="ignore") as a_file:
    with codecs.open("ISP_sort_uniq.csv", "r", encoding="utf-8", errors="ignore") as b_file:
        for a_line in a_file:
            str1 = a_line.strip().lower()
            b_file.seek(0, 0)
            for b_line in b_file:
                str2 = b_line.strip().lower()
                ratio = fuzz.ratio(str1, str2)
                if ratio > 70:
                    print("%d match :BETWEEN: %s :AND: %s" % (ratio, str1, str2))
```

## Convert a PEM certificate to JSON

Decodes a certificate with Python's built-in `ssl` module and prints it as JSON. Pass `-d` as a second argument for debug output. The script also lives in my [SSLTools](https://github.com/sanjeevik89/SSLTools) repository.

```python
import json
import os
import ssl
import sys
from collections import OrderedDict
from pprint import pprint as pp

def main():
    debug = False
    if len(sys.argv) == 3:
      if sys.argv[2] == "-d":
        debug = True

    if debug:
      print("Python {:s} on {:s}\n".format(sys.version, sys.platform))
      print("cli arg1: {:s}\n".format(sys.argv[1]))

    cert_file_name = os.path.join(os.path.dirname(__file__), sys.argv[1])
    try:
        ordered_dict = OrderedDict()
        ordered_dict = ssl._ssl._test_decode_cert(cert_file_name)
        if debug: pp(ordered_dict)

    except Exception as e:
        print("Error decoding certificate {:s}: {:s}\n".format(cert_file_name,e))

    print(json.dumps(ordered_dict))

if __name__ == "__main__":
    main()
```

## Base64-encode a string in PowerShell

The result depends on the text encoding you pick:

```powershell
[Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes("user:password"))
[Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes("user:password"))
[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes("user:password"))
```

Start an elevated (administrator) PowerShell session:

```powershell
Start-Process PowerShell -Verb RunAs
```

## Export a project without node_modules

Zip a project while leaving out `node_modules` and `deploy`:

```bash
zip -r my-app.zip my-app/ -x "*node_modules/*" -x "*deploy/*"
```

Delete everything in the current directory except `node_modules`:

```bash
find . -maxdepth 1 ! -name node_modules ! -name . -exec rm -rv {} \;
```
