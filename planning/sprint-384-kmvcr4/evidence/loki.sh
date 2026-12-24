#!/bin/sh
# Read-only log query. Usage: loki.sh '<LogQL>' <start RFC3339> <end RFC3339> [limit]
Q=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1")
s() { python3 -c 'import sys,datetime;print(int(datetime.datetime.fromisoformat(sys.argv[1].replace("Z","+00:00")).timestamp()))' "$1"; }
timeout 40 ssh root@staging.bitbrat.lan "docker exec bitbrat-staging-loki-1 wget -qO- 'http://localhost:3100/loki/api/v1/query_range?query=$Q&start=$(s "$2")000000000&end=$(s "$3")000000000&limit=${4:-50}&direction=forward'" \
 | python3 -c 'import sys,json
v=[x for r in json.load(sys.stdin)["data"]["result"] for x in r["values"]]
for t,l in sorted(v): print(l[:600])'
