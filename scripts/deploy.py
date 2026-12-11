#!/usr/bin/env python3
"""Deploy quiz-platform to Vercel via the Muse Vercel connector CLI.

Prerequisite: the Vercel connector must have team access authorized for
scope hussaindurrani85-gmailcoms-projects (team_JJgjMCRexdMa6cCHXtRVjssw).
Until then every call returns 403 "Not authorized ... re-authenticate".

Steps: create project -> create private Blob store connected to it
(auto-creates BLOB_READ_WRITE_TOKEN) -> set ADMIN_PASSWORD env ->
upload files -> create production deployment -> print URL.
Admin password is read from env ADMIN_PASSWORD or /tmp/admin_pw.txt.
Free tier only: Hobby plan + Blob free storage. No purchases.
"""
import base64, hashlib, json, os, subprocess, sys

CLI = '/opt/hatch/bin/vercel'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEAM = 'team_JJgjMCRexdMa6cCHXtRVjssw'

def call(name, args):
    r = subprocess.run([CLI, 'call-tool', '--name', name, '--arguments-json', json.dumps(args)],
                       capture_output=True, text=True)
    try:
        out = json.loads(r.stdout)
    except Exception:
        print(name, 'unparseable:', r.stdout[:500], r.stderr[:300]); sys.exit(1)
    if out.get('isError'):
        print(name, 'ERROR:', json.dumps(out.get('structuredContent', {}).get('error', out))[:800])
        sys.exit(1)
    text = ''.join(c.get('text', '') for c in out.get('content', []))
    try:
        return json.loads(text).get('result', json.loads(text))
    except Exception:
        return text

# 1. Project (ignore "already exists" by listing first)
projects = call('list_projects', {'teamId': TEAM})
plist = projects.get('projects', projects) if isinstance(projects, dict) else projects
proj = next((p for p in plist if p.get('name') == 'quiz-platform'), None)
if not proj:
    proj = call('create_project', {'teamId': TEAM, 'requestBody': {'name': 'quiz-platform', 'framework': None}})
    proj = proj.get('project', proj)
project_id = proj['id']
print('project:', project_id)

# 2. Private Blob store connected to project (free tier)
try:
    store = call('create_storage_stores_blob', {'teamId': TEAM, 'requestBody': {
        'name': 'quiz-platform-data', 'access': 'private', 'projectId': project_id}})
    print('blob store created:', json.dumps(store)[:300])
except SystemExit:
    print('blob store step failed — if it already exists, ensure it is connected to the project; continuing')

# 3. Admin password env var
pw = os.environ.get('ADMIN_PASSWORD') or open('/tmp/admin_pw.txt').read().strip()
call('create_project_env', {'idOrName': project_id, 'teamId': TEAM, 'upsert': 'true',
     'requestBody': [{'key': 'ADMIN_PASSWORD', 'value': pw, 'type': 'encrypted',
                      'target': ['production', 'preview']}]})
print('ADMIN_PASSWORD env set')

# 4. Upload files, then deploy referencing them by SHA1
files = []
for root, dirs, fs in os.walk(ROOT):
    dirs[:] = [d for d in dirs if d not in ('.data', 'node_modules', 'scripts')]
    for f in fs:
        p = os.path.relpath(os.path.join(root, f), ROOT)
        if p == 'dev-server.mjs':
            continue
        data = open(os.path.join(root, f), 'rb').read()
        sha = hashlib.sha1(data).hexdigest()
        call('upload_file', {'teamId': TEAM, 'contentLength': len(data), 'xVercelDigest': sha,
                             'requestBody': base64.b64encode(data).decode()})
        files.append({'file': p, 'sha': sha, 'size': len(data)})
        print('uploaded', p)

dep = call('create_deployment', {'teamId': TEAM, 'requestBody': {
    'name': 'quiz-platform', 'project': project_id, 'target': 'production', 'files': files,
    'projectSettings': {'framework': None, 'installCommand': 'npm install',
                        'buildCommand': None, 'outputDirectory': 'public'}}})
print('deployment:', json.dumps(dep)[:600])
print('URL: https://' + dep.get('url', 'quiz-platform.vercel.app'))
