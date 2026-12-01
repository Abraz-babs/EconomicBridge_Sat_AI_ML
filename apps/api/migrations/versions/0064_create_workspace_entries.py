"""Insurer workspace: the case log an organisation keeps on what it investigates.

One table, public.workspace_entries. Every note, status change, radar review
and report request an insurer's officers make in their workspace is a new row;
the current status of a case is simply its latest status row. Rows are never
edited or deleted by the application (standing rule: no record may go), and the
archive triggers from 0051 are attached anyway so that if anything ever does
remove or change a row, the old one is kept in public.deleted_records.

Why it matters beyond the workspace: a radar review ("water seen" / "no water"
/ "cannot tell") written by an insurer's field officer is the first ground
truth the flood check has ever had. Keep it.

subject_type   what the entry is about
  cited_event     a disaster from the cited register (subject_key = event id)
  radar_signal    a satellite flag from the daily scan (subject_key = event id)
  storm           a storm the half-hourly engine measured (subject_key = id)
  lga             an area the officer opened a case on (subject_key = LGA name)
  report_request  a signed report the organisation asked Bizra for

kind           note | status | review | request

Revision ID: 0064
Revises: 0063
"""
from typing import Sequence, Union

from alembic import op

revision: str = "0064"
down_revision: Union[str, Sequence[str], None] = "0063"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLE = "public.workspace_entries"


def upgrade() -> None:
    op.execute(
        f"""
        CREATE TABLE IF NOT EXISTS {TABLE} (
            id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
            org_id         UUID         NOT NULL REFERENCES public.organisations(id),
            tenant_id      VARCHAR(50)  NOT NULL,
            subject_type   VARCHAR(30)  NOT NULL,
            subject_key    VARCHAR(200) NOT NULL,
            subject_label  VARCHAR(300),
            kind           VARCHAR(20)  NOT NULL,
            status         VARCHAR(20),
            outcome        VARCHAR(30),
            body           TEXT,
            created_by     UUID         NOT NULL REFERENCES public.users(id),
            created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
            CONSTRAINT chk_workspace_entries_subject_type CHECK (subject_type IN
                ('cited_event', 'radar_signal', 'storm', 'lga', 'report_request')),
            CONSTRAINT chk_workspace_entries_kind CHECK (kind IN
                ('note', 'status', 'review', 'request')),
            CONSTRAINT chk_workspace_entries_status CHECK (status IS NULL OR status IN
                ('open', 'investigating', 'closed',
                 'requested', 'in_progress', 'delivered', 'declined')),
            CONSTRAINT chk_workspace_entries_outcome CHECK (outcome IS NULL OR outcome IN
                ('water_seen', 'no_water', 'cannot_tell')),
            CONSTRAINT chk_workspace_entries_body CHECK (char_length(COALESCE(body, '')) <= 4000)
        )
        """
    )
    op.execute(
        f"CREATE INDEX IF NOT EXISTS idx_workspace_entries_org "
        f"ON {TABLE} (org_id, tenant_id, created_at DESC)"
    )
    op.execute(
        f"CREATE INDEX IF NOT EXISTS idx_workspace_entries_subject "
        f"ON {TABLE} (org_id, subject_type, subject_key)"
    )
    op.execute(
        f"""
        DROP TRIGGER IF EXISTS retain_deleted_row ON {TABLE};
        CREATE TRIGGER retain_deleted_row AFTER DELETE ON {TABLE}
            FOR EACH ROW EXECUTE FUNCTION public.retain_old_row();
        DROP TRIGGER IF EXISTS retain_overwritten_row ON {TABLE};
        CREATE TRIGGER retain_overwritten_row AFTER UPDATE ON {TABLE}
            FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*)
            EXECUTE FUNCTION public.retain_old_row();
        """
    )


def downgrade() -> None:
    # Never drops the table: the entries are evidence. Only the indexes and
    # triggers this migration added are removed.
    op.execute(f"DROP TRIGGER IF EXISTS retain_overwritten_row ON {TABLE}")
    op.execute(f"DROP TRIGGER IF EXISTS retain_deleted_row ON {TABLE}")
    op.execute("DROP INDEX IF EXISTS public.idx_workspace_entries_subject")
    op.execute("DROP INDEX IF EXISTS public.idx_workspace_entries_org")
