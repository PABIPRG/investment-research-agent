from ..contracts import canonical

class Bindings:
    def __init__(self,store):self.store=store
    def all(self,principal):return [dict(r) for r in self.store.repositories.risk.bindings(principal)]
    def for_mandate(self,mid):
        row=self.store.repositories.risk.binding(mid)
        return dict(row) if row else None
    def principals(self):return [r[0] for r in self.store.repositories.risk.principals()]
    def put(self,value):
        self.store.repositories.risk.save(
            principal=value["principal"],
            ticker=value["ticker"],
            kind=value["kind"],
            config_key=value["config_key"],
            mandate_id=value["mandate_id"],
            basis_cost=value["basis_cost"],
            resolved_price=value["resolved_price"],
            generation=value["generation"],
            alive=value["alive"],
        )
    def deactivate(self,principal,code,kind):
        self.store.repositories.risk.deactivate(principal, code, kind)
    def consumed(self,mid,exclude=None):
        return self.store.repositories.risk.consumed(mid, exclude, exclude) is not None
    def decisions(self,principal):
        import json
        rows=self.store.repositories.risk.decisions(principal)
        return [{**dict(r),'position_risk':json.loads(r['basis_json'])['position_risk']} for r in rows]
