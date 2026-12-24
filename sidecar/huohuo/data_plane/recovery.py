"""Detect a restored database snapshot without copying credentials or historical facts.

Source changes replace a local stamp under the outer writer lock. A crash
between the file replace and COMMIT leaves a mismatch and requires confirmation.
This covers database restores, not rolling back the whole machine and its files.
"""
from __future__ import annotations
import uuid


def changed(store):
    stamp = uuid.uuid4().hex
    store.repositories.recovery.stamp(stamp)
    store.stage_source_stamp(stamp)


def open_checkpoint(store):
    with store.transaction():
        db = store.repositories
        row = db.recovery.checkpoint()
        local = store.read_source_stamp()
        if row and local == row[0].encode("ascii"):
            return row[1]
        epoch = ""
        if row or local is not None:
            # Keep credentials and priorities, invalidate prior adoptions, grants and
            # implicit defaults, including providers with no saved preference yet.
            epoch = uuid.uuid4().hex
            db.recovery.disable_providers()
            db.recovery.invalidate_scope()
            db.recovery.flag_review()
            db.recovery.clear_health()
            db.recovery.clear_verifications()
        db.recovery.reset(epoch)
        changed(store)
        return epoch
