"""Bounded public-source subprocesses; a slow section cannot discard ready data."""
from multiprocessing import get_context, parent_process
from multiprocessing.connection import wait
import os
import signal
import subprocess
import time
import requests


def _read(reader, request, connection, own_group):
    if own_group and os.name == 'posix':
        try:
            os.setsid()
        except PermissionError:
            pass
    try:
        connection.send(reader(request))
    except Exception as exc:
        connection.send({'source_error': 'timeout' if isinstance(exc, (TimeoutError, requests.Timeout, subprocess.TimeoutExpired)) else 'unavailable'})
    finally:
        connection.close()


def _stop(process, own_group):
    # A source can exit after leaving an SDK subprocess; reap the owned group too.
    if own_group and os.name == 'posix':
        for signum in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(process.pid, signum)
            except ProcessLookupError:
                pass
            except PermissionError:
                if process.is_alive():
                    process.kill()
            process.join(.03)
    else:
        process.join(.03)
        if process.is_alive():
            if os.name == 'nt':
                try:
                    subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'],
                                   capture_output=True, timeout=.3, check=False)
                except (OSError, subprocess.TimeoutExpired):
                    pass
            process.terminate()
            process.join(.1)
            if process.is_alive():
                process.kill()
    process.join(.1)
    process.close()


def run_sources(pending, reader, *, deadline, capacity=3):
    """Yield ready envelopes, allow dependent jobs in pending, terminate on deadline."""
    context = get_context('spawn' if os.name == 'nt' else 'fork')
    active = {}
    own_group = parent_process() is None
    try:
        while pending or active:
            while pending and len(active) < capacity and time.monotonic() < deadline:
                key, request = pending.popleft()
                receive, send = context.Pipe(duplex=False)
                process = context.Process(target=_read, args=(reader, request, send, own_group))
                process.start()
                send.close()
                active[receive] = (key, process)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if not active:
                continue
            for connection in wait(active, timeout=remaining):
                key, process = active.pop(connection)
                try:
                    value = connection.recv()
                except (EOFError, OSError):
                    value = {'source_error': 'unavailable'}
                finally:
                    connection.close()
                    _stop(process, own_group)
                yield key, value
        for key, _ in list(active.values()):
            yield key, {'source_error': 'timeout'}
        while pending:
            key, _ = pending.popleft()
            yield key, {'source_error': 'timeout'}
    finally:
        for connection, (_, process) in active.items():
            connection.close()
            _stop(process, own_group)
