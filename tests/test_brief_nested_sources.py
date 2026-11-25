"""A brief retains ready news while terminating the other real source process."""
from collections import deque
from functools import partial
import multiprocessing
import os
from queue import Empty
import subprocess
import time
import unittest
from unittest.mock import patch

from huohuo.market.source_jobs import run_sources


def _news_reader(request, *, pids):
    pids.put(os.getpid())
    if request['source'] == 'cls':
        time.sleep(10)
    return [{'id': 'ready-source-item', 'title': '本地受控新闻', 'content': '本地受控内容',
             'published_at': '2026-11-12T08:00:00+00:00', 'time_known': True}]


def _news_section(request):
    from huohuo.market import news
    reader = partial(_news_reader, pids=request['pids'])
    # Install the reader within the outer child so both fork and spawn use it.
    with patch.object(news, '_read_source', reader):
        return news.fetch_news({'limit': 20}, deadline=request['deadline'])


def _pid_exists(pid):
    if os.name == 'nt':
        result = subprocess.run(['tasklist', '/FI', f'PID eq {pid}', '/FO', 'CSV', '/NH'],
                                capture_output=True, text=True, timeout=3, check=True)
        return f'"{pid}"' in result.stdout
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


class BriefNestedSourceTests(unittest.TestCase):
    def test_completed_news_survives_slow_sibling_and_all_processes_exit(self):
        context = multiprocessing.get_context('spawn' if os.name == 'nt' else 'fork')
        before = {process.pid for process in multiprocessing.active_children()}
        pids = context.Queue()
        try:
            start = time.monotonic()
            deadline = start + 4
            result = dict(run_sources(deque([('news', {'deadline': deadline, 'pids': pids})]),
                                      _news_section, deadline=deadline))['news']
            self.assertEqual(result.get('status'), 'ok', result)
            self.assertEqual([item['id'] for item in result['data']['items']], ['ready-source-item'])
            sources = {source['source']: source for source in result['data']['sources']}
            self.assertEqual(sources['sina']['status'], 'ok')
            self.assertEqual(sources['cls']['reason'], 'timeout')
            self.assertFalse(result['complete'])
            self.assertLess(time.monotonic() - start, 5.5)
            self.assertEqual({process.pid for process in multiprocessing.active_children()}, before)
            recorded = set()
            while True:
                try:
                    recorded.add(pids.get(timeout=.2))
                except Empty:
                    break
            self.assertEqual(len(recorded), 2, 'Both real leaf sources must have started')
            self.assertFalse(any(_pid_exists(pid) for pid in recorded), 'A nested news source leaked')
        finally:
            pids.close()
            pids.join_thread()


if __name__ == '__main__':
    unittest.main()
