"""本机学习使用当前实例的领域仓储，与相关业务共享事务。"""
import json
from ..contracts import canonical
from ..execution import Conflict,Missing,digest

class Repository:
    def __init__(self,store):self.store=store
    def transaction(self):return self.store.transaction()
    def load(self,principal):
        row=self.store.repositories.personalization.state(principal)
        return (row[0],json.loads(row[1])) if row else (0,{'preferences':{'local_learning':{'enabled':False}},'behavior':{'events':[],'default':[]}})
    def save(self,principal,version,document,action,detail,at):
        self.store.repositories.personalization.save(principal, version, canonical(document))
        self.store.repositories.personalization.audit(principal, version, action, canonical(detail), at)
    def preview(self,pid,principal,version,context_version,payload):
        self.store.repositories.personalization.add_preview(pid, principal, version, context_version, canonical(payload))
    def get_preview(self,principal,pid):
        row=self.store.repositories.personalization.preview(principal, pid)
        if not row:raise Missing('偏好预览不存在或不属于当前用户')
        return {**dict(row),'payload':json.loads(row['payload'])}
    def receipt(self,principal,key,body):
        row=self.store.repositories.personalization.receipt(principal, key)
        if row:
            if row['fingerprint']!=digest(body):raise Conflict('请求标识已用于其他偏好操作')
            return json.loads(row['result'])
    def record_receipt(self,principal,key,body,result):
        self.store.repositories.personalization.save_receipt(principal, key, digest(body), canonical(result))
    def purge_learning_history(self,principal,current_preview):
        db=self.store.repositories
        db.personalization.clear_audit(principal)
        db.personalization.clear_previews(principal, current_preview)
        db.personalization.clear_receipts(principal)
