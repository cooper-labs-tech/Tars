"""Hermes's own kanban router, alone, in a throwaway HERMES_HOME. Usage: python hermes-kanban-router.py <hermes tree> <home> <port>

Unlike hermes-kanban-bench.py, this sets no HERMES_KANBAN_DB: a call that names no board resolves to Hermes's
"current" board, as it does on a gateway, so a test can switch that board and see who follows it. No dispatcher runs."""
import os, sys, importlib.util

tree, home, port = sys.argv[1], sys.argv[2], int(sys.argv[3])
os.makedirs(home, exist_ok=True)
os.environ['HERMES_HOME'] = home
os.environ['HERMES_KANBAN_HOME'] = home
for pin in ('HERMES_KANBAN_DB', 'HERMES_KANBAN_BOARD'):
    os.environ.pop(pin, None)
sys.path.insert(0, tree)

from hermes_cli import __version__ as VERSION

spec = importlib.util.spec_from_file_location('kanban_plugin_api', os.path.join(tree, 'plugins/kanban/dashboard/plugin_api.py'))
api = importlib.util.module_from_spec(spec)
sys.modules['kanban_plugin_api'] = api
spec.loader.exec_module(api)

from fastapi import FastAPI
import uvicorn

app = FastAPI()
app.include_router(api.router, prefix='/api/plugins/kanban')

@app.get('/api/status')
def status():
    return {'version': VERSION, 'auth_required': False}

uvicorn.run(app, host='127.0.0.1', port=port, log_level='warning')
