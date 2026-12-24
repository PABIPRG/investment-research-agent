"""Run core adapters inline while old source fixtures omit optional sections."""
from huohuo.market.contracts import envelope


def core_sources(pending, reader, **kwargs):
    while pending:
        key, request = pending.popleft()
        if request['kind'] in {'technical', 'directed_news', 'breadth', 'industry_context'}:
            yield key, envelope(
                request['kind'],
                {'failure_reason': 'test_omitted'},
                status='unavailable',
                complete=False,
            )
        else:
            yield key, reader(request)
