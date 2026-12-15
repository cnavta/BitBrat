import re, os, sys
root=os.getcwd()
def read(p): return open(os.path.join(root,p)).read()
# 1. names read by admin-ui config.ts and oauth-flow operator login
cfg=read('src/services/admin-ui/config.ts')
names=set(re.findall(r"'([A-Z][A-Z0-9_]{3,})'",cfg))
common=read('src/common/config.ts')
names|=set(re.findall(r"env\.(OPERATOR_LOGIN_[A-Z_]+)",common))
envref=read('documentation/reference/environment-variables.md')
sec=read('documentation/reference/secrets-catalog.md')
secrets={'MCP_AUTH_TOKEN','ADMIN_UI_SESSION_SECRET','OPERATOR_LOGIN_SECRET'}
fail=0
print(f"names read: {len(names)}")
for n in sorted(names):
    in_env=f"`{n}`" in envref; in_sec=f"### {n}" in sec
    need_sec = n in secrets
    ok = in_env and (in_sec or not need_sec)
    if n=='MCP_AUTH_TOKEN': ok = in_env and '### MCP_AUTH_TOKEN' in sec
    print(f"  {'OK ' if ok else 'MISSING'} {n} env-ref={in_env} secrets={in_sec if need_sec else '-'}")
    fail+= not ok
# 2. links in changed docs
files=sys.argv[1:]
def anchors(text):
    out=set()
    for h in re.findall(r'^#{1,6} (.+)$',text,re.M):
        a=h.strip().lower()
        a=re.sub(r'[^\w\- ]','',a).replace(' ','-')
        out.add(a)
    return out
nlinks=0
for f in files:
    t=read(f)
    t_nocode=re.sub(r'```.*?```','',t,flags=re.S)
    for m in re.finditer(r'\]\(([^)\s]+)\)',t_nocode):
        link=m.group(1)
        if link.startswith(('http://','https://','mailto:')): continue
        nlinks+=1
        path,_,frag=link.partition('#')
        target=os.path.normpath(os.path.join(os.path.dirname(f),path)) if path else f
        if not os.path.exists(os.path.join(root,target)):
            print(f"  BROKEN {f}: {link} (no file)"); fail+=1; continue
        if frag and target.endswith('.md'):
            if frag not in anchors(read(target)):
                print(f"  BROKEN {f}: {link} (no anchor)"); fail+=1
print(f"links checked: {nlinks}; failures: {fail}")
sys.exit(1 if fail else 0)
