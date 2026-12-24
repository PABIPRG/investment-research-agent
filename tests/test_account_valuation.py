import copy
import unittest
from datetime import datetime, timezone
from huohuo.investment.valuation import account_view
from huohuo.market.contracts import validate
from huohuo.market.quotes import secid

NOW=datetime(2026,10,29,2,tzinfo=timezone.utc)
def facts(holdings=None,trades=None,corrections=None):
    return {'version':3,'holdings_status':'not_recorded' if holdings is None else 'recorded','holdings':holdings or [],
            'watchlist':[],'trades':trades or [],'corrections':corrections or []}
def position(code='000001',quantity=100,cost=10):
    return {'ticker':code,'quantity':quantity,'cost_price':cost,'position_time':'2026-10-28T08:00:00+08:00'}
def trade(side,quantity,price,fees=0):
    return {'ticker':'000001','side':side,'quantity':quantity,'price':price,'fees':fees,
            'traded_at':'2026-10-29T09:40:00+08:00','affects_holdings':True,'before_quantity':100}
class Market:
    def __init__(self,rows=None,status='ok',stale=False):self.calls=[];self.rows=rows;self.status=status;self.stale=stale
    def query(self,req):
        self.calls.append(req)
        rows=self.rows if self.rows is not None else [{'code':c,'price':12,'previous_close':11,'units':{'price':'CNY/share','previous_close':'CNY/share'},'as_of':NOW.isoformat(),'stale':self.stale,'source':'fixture'} for c in req['codes']]
        return {'status':self.status,'stale':self.stale,'complete':True,'data':{'items':rows},'source':'fixture','warnings':[]}
class AccountTests(unittest.TestCase):
    def test_sources_project_only_admitted_holding_quotes_from_one_account_request(self):
        fund = dict(position('513180'), instrument_key='SSE:513180', identity_version='v7',
                    entity_id='FUND:CN:513180', quantity_unit='份', asset_type='fund')
        price = {'code':'513180', 'instrument_key':'SSE:513180', 'price':1.237, 'previous_close':1.25,
                 'pct_change':999, 'price_type':'exchange_last', 'adjustment':'none', 'currency':'CNY',
                 'units':{'price':'CNY/share','previous_close':'CNY/share'}, 'as_of':NOW.isoformat()}
        stock = {'code':'000001', 'price':12.3, 'previous_close':12, 'units':price['units'], 'as_of':NOW.isoformat()}
        market = Market([price, stock, dict(stock,code='600519')])
        view = account_view(facts([position(), fund]), market, now=NOW)
        self.assertEqual(market.calls, [{'operation':'quotes','codes':['000001','513180'],'asset_scope':'investment'}])
        self.assertEqual((view['fact_version'],view['quote_status']), (3,'ok'))
        by_code = {item['code']:item for item in view['sources']}
        self.assertEqual(set(by_code), {'000001','513180'})
        self.assertEqual(by_code['000001']['price'], 12.3)
        self.assertEqual(by_code['000001']['pct_change'], 2.5)
        self.assertEqual(by_code['513180']['price'], 1.237)
        self.assertEqual(by_code['513180']['pct_change'], -1.04)
        self.assertEqual(by_code['513180']['instrument_key'], fund['instrument_key'])
        self.assertEqual(by_code['513180']['identity_version'], fund['identity_version'])
        self.assertEqual(by_code['513180']['entity_id'], fund['entity_id'])
        self.assertEqual(by_code['513180']['unit'], '份')
        self.assertEqual(by_code['513180']['quote_as_of'], NOW.isoformat())
        self.assertEqual(view['market_value']['value'], 1353.7)
        self.assertEqual(view['daily_pnl']['value'], 28.7)
        for invalid in [{'price_type':'fund_nav'}, {'instrument_key':'SZSE:513180'}, {'currency':'USD'}]:
            with self.subTest(invalid=invalid):
                rejected = account_view(facts([fund]), Market([{**price, **invalid}]), now=NOW)
                self.assertEqual(rejected['sources'], [])
                self.assertEqual(rejected['missing_codes'], ['513180'])

    def test_quote_change_needs_positive_same_unit_previous_close_and_preserves_zero(self):
        price = {'code':'000001','price':12,'pct_change':0,'previous_close':12,
                 'units':{'price':'CNY/share','previous_close':'CNY/share'},'as_of':NOW.isoformat()}
        for change in [{'previous_close':None}, {'previous_close':0}, {'previous_close':-1},
                       {'previous_close':True}, {'previous_close':float('nan')},
                       {'units':{'price':'CNY/share','previous_close':'point'}}]:
            with self.subTest(change=change):
                view = account_view(facts([position()]), Market([{**price, **change}]), now=NOW)
                self.assertEqual(view['sources'][0]['price'], 12)
                self.assertIsNone(view['sources'][0]['pct_change'])
                self.assertIsNone(view['daily_pnl']['value'])
        self.assertEqual(account_view(facts([position()]), Market([price]), now=NOW)['sources'][0]['pct_change'],0)

    def test_empty_missing_failed_and_cached_quotes_are_distinct(self):
        class Failure:
            def query(self, request):
                raise TimeoutError('fixture')
        for market, status in [(Market([]),'ok'), (Market(status='empty'),'empty'),
                               (Market(status='unavailable'),'error'), (Failure(),'error')]:
            with self.subTest(status=status):
                view = account_view(facts([position()]), market, now=NOW)
                self.assertEqual(view['quote_status'], status)
                self.assertEqual(view['sources'], [])
                self.assertEqual(view['missing_codes'], ['000001'])
                self.assertIsNone(view['market_value']['value'])
        stale = account_view(facts([position()]), Market(stale=True), now=NOW)
        self.assertEqual(stale['quote_status'],'ok')
        self.assertTrue(stale['sources'][0]['stale'])
        self.assertEqual(stale['sources'][0]['price'], 12)

    def test_source_time_and_staleness_stay_with_each_accepted_quote(self):
        rows = [
            {'code':code, 'price':12, 'units':{'price':'CNY/share'}, 'as_of':stamp}
            for code,stamp in [('000001','2026-10-29T01:57:00Z'), ('600519','2026-10-29T01:56:59Z')]
        ]
        view = account_view(facts([position(),position('600519')]), Market(rows), now=NOW)
        self.assertEqual([s['stale'] for s in view['sources']], [False,True])
        self.assertEqual([s['quote_as_of'] for s in view['sources']], [r['as_of'] for r in rows])
        self.assertEqual(view['market_value']['status'], 'stale')

    def test_empty_success_is_zero_without_quote_request(self):
        m=Market();v=account_view(facts(),m,now=NOW)
        self.assertEqual(v['holdings_count'],0);self.assertEqual(v['watchlist_count'],0)
        for key in ['market_value','holding_cost','daily_pnl']:self.assertEqual(v[key]['value'],0)
        self.assertEqual(v['holdings_status'],'not_recorded');self.assertEqual(m.calls,[])
        self.assertEqual(v['quote_status'],'not_requested')
        self.assertEqual(v['sources'],[])
    def test_market_value_cost_and_daily_change(self):
        m=Market();v=account_view(facts([position()]),m,now=NOW)
        self.assertEqual(v['market_value']['value'],1200);self.assertEqual(v['holding_cost']['value'],1000)
        self.assertEqual(v['daily_pnl']['value'],100);self.assertEqual(v['fact_version'],3)
    def test_quote_failure_is_not_zero_and_cost_is_independent(self):
        v=account_view(facts([position()]),Market(status='unavailable'),now=NOW)
        self.assertIsNone(v['market_value']['value']);self.assertEqual(v['market_value']['status'],'unavailable')
        self.assertEqual(v['holding_cost']['value'],1000)
    def test_missing_one_quote_does_not_publish_partial_total(self):
        row={'code':'000001','price':12,'previous_close':11,'units':{'price':'CNY/share','previous_close':'CNY/share'},'as_of':NOW.isoformat()}
        v=account_view(facts([position(),position('600519')]),Market([row]),now=NOW)
        self.assertIsNone(v['market_value']['value']);self.assertIn('600519',v['missing_codes'])
    def test_unknown_cost_does_not_prevent_market_value(self):
        v=account_view(facts([position(cost=None)]),Market(),now=NOW)
        self.assertEqual(v['market_value']['value'],1200);self.assertIsNone(v['holding_cost']['value'])
    def test_stale_quote_is_labeled_reference_and_not_current_daily_pnl(self):
        row={'code':'000001','price':12,'previous_close':11,'units':{'price':'CNY/share','previous_close':'CNY/share'},'as_of':'2026-10-28T07:00:00+00:00','stale':True}
        v=account_view(facts([position()]),Market([row],stale=True),now=NOW)
        self.assertEqual(v['market_value']['value'],1200);self.assertEqual(v['market_value']['status'],'stale')
        self.assertIsNone(v['daily_pnl']['value'])
    def test_buy_and_sell_use_actual_prices_and_fees(self):
        v=account_view(facts([position(quantity=140)],[trade('buy',50,11.5,2),dict(trade('sell',10,12,1),before_quantity=150)]),Market(),now=NOW)
        self.assertEqual(v['daily_pnl']['value'],122)
    def test_closed_position_can_have_nonzero_daily_profit(self):
        v=account_view(facts([],[dict(trade('buy',100,10,1),before_quantity=0),trade('sell',100,12,1)]),Market(),now=NOW)
        self.assertEqual(v['market_value']['value'],0);self.assertEqual(v['daily_pnl']['value'],198)
    def test_sold_out_opening_position_keeps_only_the_existing_daily_pnl_source(self):
        v=account_view(facts([],[trade('sell',100,12,1)]),Market(),now=NOW)
        self.assertEqual(v['daily_pnl']['value'],99)
        self.assertEqual(v['holdings_count'],0)
        self.assertEqual(v['sources'][0]['code'],'000001')
        self.assertNotIn('price',v['sources'][0])
        self.assertNotIn('pct_change',v['sources'][0])
    def test_today_correction_or_record_only_trade_leaves_daily_unknown(self):
        for f in [facts([position()],corrections=[{'ticker':'000001','effective_at':NOW.isoformat(),'before':None,'after':position()}]),
                  facts([],trades=[dict(trade('buy',100,10),affects_holdings=False)])]:
            self.assertIsNone(account_view(f,Market(),now=NOW)['daily_pnl']['value'])
    def test_quote_wrong_unit_time_or_duplicate_is_unknown(self):
        row={'code':'000001','price':12,'previous_close':11,'units':{'price':'point','previous_close':'point'},'as_of':NOW.isoformat()}
        valid=dict(row,units={'price':'CNY/share'})
        for rows in [[row],[dict(valid,as_of=None)],[valid,valid],[dict(valid,instrument_key='SSE:000001')],
                     [dict(valid,as_of='2026-10-29T02:00:31+00:00')]]:
            view=account_view(facts([position()]),Market(rows),now=NOW)
            self.assertIsNone(view['market_value']['value'])
            self.assertEqual(view['sources'],[])
    def test_funds_require_explicit_scope_and_correct_exchange(self):
        with self.assertRaises(Exception):validate({'operation':'quotes','codes':['513130']})
        self.assertEqual(validate({'operation':'quotes','codes':['513130','159740'],'asset_scope':'investment'})['codes'],['513130','159740'])
        self.assertEqual(secid('513130'),'1.513130');self.assertEqual(secid('159740'),'0.159740')
    def test_before_trade_quote_cannot_be_current_daily_profit(self):
        row={'code':'000001','price':12,'previous_close':11,'units':{'price':'CNY/share','previous_close':'CNY/share'},'as_of':'2026-10-29T01:31:00+00:00'}
        v=account_view(facts([position(quantity=150)],[trade('buy',50,11.5)]),Market([row]),now=NOW)
        self.assertIsNone(v['daily_pnl']['value'])
    def test_read_does_not_mutate_facts(self):
        f=facts([position()]);before=copy.deepcopy(f)
        account_view(f,Market(),now=NOW)
        self.assertEqual(f,before)
    def test_more_than_twenty_is_explicit_gap_without_partial_query(self):
        holdings=[position('600'+str(i).zfill(3)) for i in range(21)]
        m=Market();v=account_view(facts(holdings),m,now=NOW)
        self.assertEqual(m.calls,[]);self.assertIsNone(v['market_value']['value'])
        self.assertEqual(len(v['missing_codes']),21)
        self.assertEqual(v['quote_status'],'limit')
        self.assertEqual(v['sources'],[])
