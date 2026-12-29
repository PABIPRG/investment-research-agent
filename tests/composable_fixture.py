"""Local browser fixture. Only market responses are synthetic; the gateway and writes are real."""
from datetime import timedelta
from unittest.mock import patch

from huohuo.data_plane import AkShareProvider
from source_fixtures import calendar, grant
from test_source_agreements import RIGHTS
from test_source_gateway import Synthetic, bar


def assemble(service, root, stack):
    owner = service.config["principal"]
    registry = service.data_plane_registry
    today = service.strategies.today()
    days = [(today-timedelta(days=i)).isoformat() for i in range(2600,-1,-1)]
    service.data_plane_gateway.completed_cutoff = lambda: days[-1]
    calendar(registry,days,owner,grant_default=False)
    stamp = root/"composable.seeded"
    if not stamp.exists():
        for cid in ("directory","baostock","akshare","sina_tencent"):
            grant(registry,cid,owner,rights=RIGHTS)
        stamp.touch()

    def bars(sessions, step):
        times = [f"{m//60:02d}:{m%60:02d}" for opening in (570,780)
                 for m in range(opening+step, opening+121, step)]
        return [dict(bar(day,10+(i%24)/30+(0.5 if i%6==2 else 0)),
                     timestamp=day+"T"+t+"+08:00",volume=3000 if i%6==1 else 1000)
                for i,day in enumerate(sessions) for t in times]

    def minute(payload):
        assert payload["function"]=="stock_zh_a_minute"
        return {"records":bars(days[-46:],int(payload["kwargs"]["period"]))}

    def approved_minutes(worker, payload, **kwargs):
        assert worker == "baostock_minute" and payload["timeframe"] in ("5m", "15m", "30m", "60m")
        return bars([d for d in days if payload["start"] <= d <= payload["end"]],int(payload["timeframe"][:-1]))

    class FixtureBaoStock(Synthetic):
        def fetch(self, request, config):
            if request.capability == "intraday_ohlcv":
                from huohuo.data_plane.providers.strategy import minutes
                return minutes(self, request)
            return super().fetch(request, config)

    def daily(req, _):
        assert req.capability=="daily_ohlcv"
        return [dict(bar(d,20+i/200+(1 if i%12==3 else 0)),volume=3000 if i%12==3 else 1000)
                for i,d in enumerate(req.expected_sessions)]

    def membership(code, as_of=None, **kwargs):
        assert code=="970035"
        return dict(index_code=code,index_name="深证光伏",canonical_name="深证光伏",
                    members=[{"code":"300274","name":"阳光电源"},{"code":"002594","name":"比亚迪"}],
                    snapshot_kind="current_snapshot",source="国证指数（测试样本）",
                    source_url="https://www.cnindex.com.cn/",as_of=as_of or days[-2],
                    fetched_at=days[-2]+"T10:00:00+08:00",historical_backtest=False,
                    future_shadow=True,notice="仅用于本地验证",membership_valid_from=days[-120],
                    membership_valid_to=days[-1])

    registry.register(AkShareProvider(caller=minute))
    # The scheduled window selects adjusted BaoStock bars even for a short manual replay.
    stack.enter_context(patch("huohuo.data_plane.providers.strategy.guarded_worker", approved_minutes))
    FixtureBaoStock(registry,read=daily)
    for method in ("current_members","members_as_of"):
        stack.enter_context(patch("huohuo.market.sector_membership."+method,side_effect=membership))
