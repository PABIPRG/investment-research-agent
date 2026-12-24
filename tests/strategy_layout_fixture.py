"""Standalone pre-agreement strategy records for the layout compatibility suite only."""
from pathlib import Path
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.strategies.service import Strategies


def layout_model(config, clock, stack):
    # Separate from the V1.5 server's store and never used by strategy creation or kit UAT.
    assert config["provider"] == "huohuo-test" and config["host"] == "127.0.0.1"
    repo = Repository(Path(config["database"]).with_name("layout-only.sqlite"), clock=lambda:clock[0])
    stack.callback(repo.close)
    core = Mandates(repo,config["principal"])
    def no_prices(*args):
        raise AssertionError("Layout replay never executes a new backtest")
    return Strategies(core.store,history=no_prices,clock=lambda:clock[0])


def legacy_decisions(strategies, owner, watch, recovering):
    def review(action, strategy, key, **extra):
        payload = dict(strategy_id=strategy["id"], revision=strategy["revision"], **extra)
        preview = strategies.prepare(owner, "fixture", dict(request_key=key, action=action, payload=payload))
        return strategies.commit(owner, "fixture", dict(preview_id=preview["preview_id"],request_key=key))
    from huohuo.strategies.storage import Documents
    watch["evolve"]["state"] = "active"
    Documents(strategies.store, owner).set("strategies", watch["id"], watch)
    result = review("evolve",watch,"fixture-watch-assessment")
    review("apply",watch,"fixture-watch-application",preview_token=result["evolution"]["preview_token"])
    review("evolve",recovering,"fixture-evolution")
