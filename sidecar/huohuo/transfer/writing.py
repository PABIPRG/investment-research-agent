"""执行已经预览的计划；所有领域写入由外层同一 SQLite 事务覆盖。"""
from ..contracts import canonical
from ..execution import digest
from ..investment.service import Investment
from ..investment.instruments import identity
from .mandates import write_mandates


def write_facts(service,principal,plan,batch,at):
    db=service.store.repositories
    old_version,before,_=Investment(service.store)._load(principal)
    after=plan['facts']
    if before==after: return {'changed':False,'version':old_version}
    version=old_version+1
    if before['default']!=after['default']:
        after['snapshots'].append({'snapshot_id':'import-'+digest([batch,principal])[:32],'source':'legacy_import','effective_at':at,
            'previous_snapshot_id':after['snapshots'][-1].get('snapshot_id') if after['snapshots'] else None,'positions':after['default']})
    encoded=canonical(after)
    db.investment.save_facts(principal, version, encoded, at)
    db.investment.save_version(principal, version, encoded, at)
    db.investment.audit(
        principal, version, 'legacy_import',
        canonical({'batch_id':batch,'selected':plan['selected'],'rules':plan['rules']}), at,
    )
    codes=sorted({x['ticker'] for x in before['default']+after['default']+before['watchlist']+after['watchlist']})
    event_id='investment:'+digest([principal,version])
    event={'event_id':event_id,'hook_type':'investment.facts_revised','schema_version':'1','producer':'huohuo-investment','occurred_at':at,'observed_at':at,
        'subject_ids':[(after.get('security_bindings',{}).get(x) or before.get('security_bindings',{}).get(x)
                         or {'entity_id':identity(x)})['entity_id'] for x in codes],
        'source_version':str(version),'content_hash':digest(after),
        'payload':{'principal_id':principal,'fact_version':version,'previous_version':old_version,'change_type':'legacy_import','feature_key':'legacy_import',
                   'changed_fields':plan['selected'],'ticker':None,'batch_id':batch}}
    db.investment.publish(event_id, principal, version, canonical(event))
    return {'changed':True,'version':version,'event_id':event_id}


def write_strategy_runtime(service,principal,plan,batch,at):
    db=service.store.repositories
    runtime=plan.get('strategy_runtime') or {}
    collections=runtime.get('collections') or {}
    for collection,documents in collections.items():
        if collection not in ('strategy_backtests','shadows','shadow_equity',
                              'evolution_previews','gene_archive','events_ledger'):
            continue
        for key,document in documents.items():
            db.strategies.save_document(principal, collection, str(key), canonical(document))
    strategies={record['id']:record for record in plan.get('strategies') or []}
    for position in runtime.get('positions') or []:
        strategy=strategies.get(position['strategy_id'])
        if not strategy:
            continue
        db.signals.save_position(
            principal=principal,
            strategy_id=position['strategy_id'],
            symbol=position['symbol'],
            name=position['name'],
            status=position['status'],
            quantity=position['quantity'],
            avg_cost=position.get('avg_cost'),
            entry_date=position.get('entry_date'),
            last_price=position.get('last_price'),
            market_value=position.get('market_value',0.0),
            cash=position.get('cash',0.0),
            equity=position.get('equity',0.0),
            signal_intent=position.get('signal_intent',0),
            track_from=position['track_from'],
            updated_day=position['updated_day'],
            updated_at=service.clock(),
        )
    added=0
    for signal in runtime.get('signals') or []:
        strategy=strategies.get(signal['strategy_id'])
        if not strategy:
            continue
        signal_id='SIG_'+digest([
            principal,'legacy_import',batch,signal['strategy_id'],signal['symbol'],
            signal['signal_date'],signal['trade_date'],signal['side'],
        ])[:32]
        inserted=db.signals.add_signal(
            identifier=signal_id,
            principal=principal,
            strategy_id=signal['strategy_id'],
            strategy_revision=strategy['revision'],
            run_id='LEGACY_'+digest([batch,signal['strategy_id']])[:24],
            symbol=signal['symbol'],
            name=signal['name'],
            side=signal['side'],
            signal_date=signal['signal_date'],
            trade_date=signal['trade_date'],
            price=signal['price'],
            quantity=signal['quantity'],
            before_quantity=signal['before_quantity'],
            after_quantity=signal['after_quantity'],
            realized_pnl=signal.get('realized_pnl'),
            notification_state='disabled',
            evidence=canonical([]),
            created_at=service.clock(),
        )
        added+=inserted
    return {'positions':len(runtime.get('positions') or []),'signals_added':added}


def write_plan(service,principal,plan,package,batch,at):
    db=service.store.repositories
    facts=write_facts(service,principal,plan,batch,at)
    for record in plan['strategies']:
        db.strategies.import_strategy(principal, record['id'], canonical(record))
    strategy_runtime=write_strategy_runtime(service,principal,plan,batch,at)
    write_mandates(service.store,plan['mandates'])
    archives=0
    for item in plan['archives']:
        identifier='ARCH_'+digest([principal,item['category'],item['source_id'],item['document']])[:32]
        source={'format':'legacy_product','source_digest':package['source_digest'],'source_id':item['source_id'],'readonly':True,'new_research_evidence':False,'dsh_session':False}
        inserted=db.transfer.add_archive(
            identifier=identifier,
            principal=principal,
            batch_id=batch,
            category=item['category'],
            source_id=item['source_id'],
            title=item['title'],
            document=canonical(item['document']),
            source=canonical(source),
            imported_at=at,
        )
        archives+=inserted
    return {'facts':facts,'strategies':len(plan['strategies']),'strategy_runtime':strategy_runtime,
            'mandates':len(plan['mandates']),'archives_added':archives}
