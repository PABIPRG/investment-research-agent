"""本次实体确认 UAT：真实 API/SQLite，证券目录为合成夹具，不连接资料源。"""
import json
import sys
import os
import threading
from pathlib import Path
from huohuo import server as api
from huohuo.research_entities.models import EntityInstance
from huohuo.research_entities.registry.entity_types import ENTITY_TYPE_REGISTRY

group_names=['图标证券组','图标公司组','图标产业组','图标主题组','图标资金组','图标宏观组']
samples=[EntityInstance(entity_id=f'SAMPLE:{t.type_code}',entity_type_code=t.type_code,
    canonical_name=f'{t.type_name}样例',aliases=[group_names[int(t.parent_code[-2:])-1]],
    source='明确合成的分类图标样例') for t in ENTITY_TYPE_REGISTRY.values()]

config=json.loads(Path(sys.argv[1]).read_text())
index_uat = os.environ.get('HUOHUO_INDEX_UAT') == '1'
if index_uat:
    from index_alert_ui_fixture import install, IndexFixture
    install(api, config)
with api.Service(config) as service:
    if index_uat:
        service.fixture = IndexFixture(service)
    service.mandates.entities.directory=lambda:{'status':'ok','rows':[
        {'code':'002518','name':'科士达','exchange':'SZSE'},
        {'code':'000001','name':'平安银行','exchange':'SZSE','aliases':['平安']},
        {'code':'601318','name':'中国平安','exchange':'SSE','aliases':['平安']},
    ],'discovered_entities':samples,'source':{'provider':'明确合成的实体确认验收目录'}}
    def lifetime():
        sys.stdin.buffer.read()
        service.shutdown()
    threading.Thread(target=lifetime,daemon=True).start()
    print('ready',flush=True)
    service.serve_forever(poll_interval=.1)
