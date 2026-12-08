#!/usr/bin/env python3
"""Read-only public-schema snapshot + independently verified table-data recovery.

No source writes. Full public pg_dump is retained; verification deliberately loads
only table data into a bare, isolated local PostgreSQL, never application jobs,
triggers, functions, cron or credentials. It is not a whole-Supabase restore.

Two modes:

* default — take a snapshot, verify it in a disposable local database, seal it.
* ``--verify-artifact PATH`` — recovery drill: open a *sealed* artifact with the
  private key, check the manifest and the dump checksum, restore the table data
  into a disposable local database and compare every table fingerprint. This is
  the path a real recovery would take, so it is the only one that proves the
  backup can actually be read after the source is gone.
"""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import time
from urllib.parse import urlparse

import psycopg
from psycopg import sql
from backup_diagnostics import safe_failure

PHASE = 'preflight'
ROOT = Path(__file__).resolve().parent.parent
REQUIRED = {'news_articles_shadow', 'news_events_shadow', 'news_event_articles_shadow',
            'news_event_classifications_shadow', 'market_forecasts_v2', 'forecast_outcomes_v2',
            'event_price_impacts_v2', 'daily_snapshots', 'asset_price_snapshots_v2',
            'asset_instruments_v2', 'legacy_gold_cache_20261121'}

# Every artifact written from now on carries the table definitions it needs to be
# restored without the source database. Older artifacts (format 1) do not, so the
# drill refuses them instead of pretending to have verified a recovery.
MANIFEST_FORMAT = 2


def run(args, **kwargs):
    # No DSNs or raw subprocess errors in public workflow logs.
    if args[0] in ('pg_dump', 'pg_restore') and os.environ.get('BACKUP_PG_IMAGE'):
        directory = os.environ['BACKUP_PRIVATE_TEMP']
        env = kwargs.get('env', os.environ)
        forwarded = [part for key in env if key.startswith('PG') for part in ('--env', key)]
        args = ['docker', 'run', '--rm', '--network', 'host', '--user', f'{os.getuid()}:{os.getgid()}',
                '--volume', f'{directory}:{directory}', *forwarded, os.environ['BACKUP_PG_IMAGE'], *args]
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600, **kwargs)
    if result.returncode:
        raise RuntimeError(f'{Path(args[0]).name} failed (details withheld; may contain private database data)')
    return result.stdout


def pg_environment(dsn):
    values = psycopg.conninfo.conninfo_to_dict(dsn)
    allowed = {'host', 'port', 'dbname', 'user', 'password', 'sslmode', 'connect_timeout', 'sslrootcert', 'channel_binding', 'application_name'}
    if set(values) - allowed:
        raise RuntimeError('Unsupported connection options')
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    for key, value in values.items():
        env['PGDATABASE' if key == 'dbname' else 'PG' + key.upper()] = value
    return env


def connection_settings(conn):
    conn.execute("SET client_encoding = 'UTF8'")
    conn.execute("SET TIME ZONE 'UTC'")
    conn.execute("SET extra_float_digits = 3")
    conn.execute("SET statement_timeout = '120s'")
    conn.execute("SET lock_timeout = '5s'")


def table_fingerprint(conn, name):
    query = sql.SQL('COPY (SELECT row_to_json(t)::text FROM public.{} t ORDER BY (row_to_json(t)::text) COLLATE "C") TO STDOUT').format(sql.Identifier(name))
    digest, count = hashlib.sha256(), 0
    with conn.cursor().copy(query) as stream:
        for block in stream:
            raw = bytes(block)
            digest.update(raw)
            count += raw.count(b'\n')
    return {'rows': count, 'sha256_ordered_copy_json': digest.hexdigest()}


def ensure_disposable_target(target, source=''):
    """The restore target must be a dedicated local database, never the source."""
    parsed = urlparse(target)
    if parsed.hostname not in ('127.0.0.1', 'localhost', '::1') or parsed.path != '/market_pulse_restore' or target == source:
        raise RuntimeError('Restore target must be the dedicated LOCAL market_pulse_restore database')


def create_table_statement(name, columns):
    definitions = []
    for col, kind, generated, expression in columns:
        if generated:
            if generated != 's' or not expression:
                raise RuntimeError('Unsupported generated column definition in restore snapshot')
            definitions.append(sql.SQL('{} {} GENERATED ALWAYS AS ({}) STORED').format(
                sql.Identifier(col), sql.SQL(kind), sql.SQL(expression)))
        else:
            definitions.append(sql.SQL('{} {}').format(sql.Identifier(col), sql.SQL(kind)))
    return sql.SQL('CREATE TABLE public.{} ({})').format(sql.Identifier(name), sql.SQL(',').join(definitions))


def restore_and_verify(dump, manifest, schema, target, temp):
    """Load TABLE DATA only into an empty local database and compare fingerprints.

    Table definitions come from the manifest, never from re-reading the source:
    after a real incident the source is gone, so an artifact that cannot rebuild
    its own tables cannot be restored at all.
    """
    global PHASE
    started = time.time()
    PHASE = 'restore-connect'
    with psycopg.connect(target, autocommit=True, connect_timeout=10) as recovered:
        connection_settings(recovered)
        if recovered.execute("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')").fetchone()[0]:
            raise RuntimeError('Restore database is not empty; nothing was overwritten')
        PHASE = 'restore-data'
        for name, cols in schema.items():
            recovered.execute(create_table_statement(name, cols))
        listing = run(['pg_restore', '--list', str(dump)]).decode()
        # Load only TABLE DATA records. Do not activate captured triggers,
        # functions, policies, sequences or cron during the restore drill.
        entries = [line for line in listing.splitlines() if ' TABLE DATA public ' in line and not line.startswith(';')]
        if len(entries) != len(schema):
            raise RuntimeError('Archive table-data inventory differs from snapshot')
        toc = temp / 'data.list'
        toc.write_text('\n'.join(entries) + '\n')
        run(['pg_restore', '--exit-on-error', '--no-owner', '--no-privileges',
             f'--use-list={toc}', '--dbname', 'market_pulse_restore', str(dump)], env=pg_environment(target))
        PHASE = 'verify-data'
        for name, fingerprint in manifest['tables'].items():
            if table_fingerprint(recovered, name) != fingerprint:
                raise RuntimeError('Restored content differs from the exported snapshot')
    return {'restore_seconds': round(time.time() - started, 3),
            'tables': len(manifest['tables']),
            'rows': sum(int(item.get('rows', 0)) for item in manifest['tables'].values())}


def schema_from_manifest(manifest):
    schema = manifest.get('schema')
    if not isinstance(schema, dict) or not schema:
        raise RuntimeError('Artifact manifest carries no table definitions; recovery cannot be verified without the source')
    if set(schema) != set(manifest.get('tables') or {}):
        raise RuntimeError('Artifact manifest table list and definitions disagree')
    return {name: [list(column) for column in columns] for name, columns in schema.items()}


def verify_artifact(artifact, private_key):
    """Recovery drill over a sealed artifact: decrypt, restore, compare."""
    global PHASE
    target = os.environ.get('BACKUP_RESTORE_URL', '')
    ensure_disposable_target(target)
    key_path = Path(private_key)
    if not key_path.is_file():
        raise RuntimeError('Recovery private key is not available; the artifact cannot be opened')
    sealed = Path(artifact)
    if not sealed.is_file() or sealed.suffix != '.mpbackup':
        raise RuntimeError('Sealed artifact is missing or is not a .mpbackup envelope')
    started = time.time()
    with tempfile.TemporaryDirectory(prefix='mp-recovery-') as temporary:
        temp = Path(temporary)
        os.environ['BACKUP_PRIVATE_TEMP'] = str(temp)
        dump = temp / 'public.dump'
        archive = temp / 'recovery.tar'
        PHASE = 'decrypt'
        run(['node', str(ROOT / 'scripts/backup-envelope.mjs'), 'decrypt', str(sealed), str(archive), str(key_path)])
        PHASE = 'extract'
        with tarfile.open(archive) as tar:
            for member in tar.getmembers():
                if member.name not in ('public.dump', 'manifest.json') or not member.isfile():
                    raise RuntimeError('Artifact contains an unexpected entry')
            tar.extractall(temp, filter='data')
        manifest = json.loads((temp / 'manifest.json').read_text())
        PHASE = 'manifest'
        if int(manifest.get('format', 1)) < MANIFEST_FORMAT:
            raise RuntimeError('Artifact manifest predates schema capture; recovery cannot be verified without the source')
        if not manifest.get('restore_verified'):
            raise RuntimeError('Artifact was never restored successfully before sealing')
        if not dump.is_file():
            raise RuntimeError('Artifact has no dump to restore')
        with dump.open('rb') as handle:
            if hashlib.file_digest(handle, 'sha256').hexdigest() != manifest.get('dump_sha256'):
                raise RuntimeError('Decrypted dump does not match the manifest checksum')
        result = restore_and_verify(dump, manifest, schema_from_manifest(manifest), target, temp)
        result.update({'verified': True, 'artifact': sealed.name,
                       'drill_seconds': round(time.time() - started, 3),
                       'source_version': manifest.get('source_version')})
        return result


def main():
    global PHASE
    if len(sys.argv) > 1:
        if sys.argv[1] != '--verify-artifact' or len(sys.argv) != 3:
            raise RuntimeError('Usage: history-backup.py [--verify-artifact PATH]')
        print(json.dumps(verify_artifact(sys.argv[2], os.environ.get('BACKUP_PRIVATE_KEY', ''))))
        return
    source = os.environ.get('SUPABASE_DB_URL', '')
    target = os.environ.get('BACKUP_RESTORE_URL', '')
    ensure_disposable_target(target, source)
    if not source:
        raise RuntimeError('SUPABASE_DB_URL is not configured; no backup was created')
    expected_host = 'db.hekzplfftannlzwvgwwm.supabase.co'
    source_host = urlparse(source).hostname or ''
    fixture = os.environ.get('BACKUP_FIXTURE') == '1'
    pooler_ok = source_host.endswith('.pooler.supabase.com') and urlparse(source).username == 'postgres.hekzplfftannlzwvgwwm'
    if fixture and (source_host not in ('127.0.0.1', 'localhost', '::1') or urlparse(source).path != '/market_pulse_source'):
        raise RuntimeError('Fixture source must be the dedicated local source database')
    if not fixture and source_host != expected_host and not pooler_ok:
        raise RuntimeError('Source is not the authorized Supabase project/pooler')
    recipient = Path(os.environ.get('BACKUP_RECIPIENT', ROOT / 'config/backup-recipient.pem'))
    if not recipient.is_file():
        raise RuntimeError('Public recovery recipient is missing')
    output = Path(os.environ.get('BACKUP_OUTPUT', ROOT / '.local/encrypted-backups'))
    output.mkdir(parents=True, exist_ok=True)
    started = time.time()
    # All plaintext stays in an ephemeral private temporary directory, never in
    # the artifact directory, Git or command output.
    with tempfile.TemporaryDirectory(prefix='mp-backup-') as temporary:
        temp = Path(temporary)
        os.environ['BACKUP_PRIVATE_TEMP'] = str(temp)
        dump = temp / 'public.dump'
        manifest = {'format': MANIFEST_FORMAT, 'scope': 'all public base tables plus full public schema dump',
                    'verification_scope': 'table data restored into isolated local PostgreSQL, not complete Supabase service recovery',
                    'fixture': fixture, 'started_at_unix': started,
                    'git_commit': os.environ.get('GITHUB_SHA', 'local'), 'tables': {}, 'schema': {}}
        PHASE = 'source-connect'
        with psycopg.connect(source, autocommit=True, connect_timeout=20) as conn:
            PHASE = 'snapshot'
            connection_settings(conn)
            conn.execute('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
            # Guard against an accidentally configured DSN for a different project.
            if not fixture:
                required = conn.execute("SELECT count(*) FROM public.data_slot_registry").fetchone()[0]
                if required < 1:
                    raise RuntimeError('Source identity preflight failed')
            snapshot = conn.execute('SELECT pg_export_snapshot()').fetchone()[0]
            manifest['source_version'] = conn.execute('SHOW server_version').fetchone()[0]
            tables = [r[0] for r in conn.execute("SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' ORDER BY c.relname")]
            if not REQUIRED.issubset(tables):
                raise RuntimeError('Required historical tables are missing')
            if conn.execute("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('p','f')").fetchone()[0]:
                raise RuntimeError('Partitioned/foreign tables require an explicit backup extension')
            # Keep STORED generated expressions when recreating the isolated
            # schema: pg_restore omits generated columns from COPY input, while
            # row_to_json fingerprints include their computed values.
            columns = {}
            for name in tables:
                columns[name] = conn.execute("SELECT a.attname, format_type(a.atttypid,a.atttypmod), a.attgenerated, CASE WHEN a.attgenerated <> '' THEN pg_get_expr(d.adbin,d.adrelid) END FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=%s::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum", ('public.' + '"' + name.replace('"', '""') + '"',)).fetchall()
                manifest['tables'][name] = table_fingerprint(conn, name)
                # The artifact must be able to rebuild its own tables.
                manifest['schema'][name] = [[col, kind, generated, expression] for col, kind, generated, expression in columns[name]]
            # Password/DSN is passed only via subprocess environment, never argv.
            env = pg_environment(source)
            env['PGOPTIONS'] = '-c default_transaction_read_only=on -c statement_timeout=120000 -c lock_timeout=5000'
            PHASE = 'dump'
            run(['pg_dump', '--format=custom', '--schema=public', '--no-owner', '--no-privileges', '--lock-wait-timeout=5s', f'--snapshot={snapshot}', f'--file={dump}'], env=env)
            conn.execute('COMMIT')
        with dump.open('rb') as archive_bytes:
            manifest['dump_sha256'] = hashlib.file_digest(archive_bytes, 'sha256').hexdigest()
        manifest['restore_seconds'] = restore_and_verify(dump, manifest, columns, target, temp)['restore_seconds']
        manifest['restore_verified'] = True
        manifest['finished_at_unix'] = time.time()
        (temp / 'manifest.json').write_text(json.dumps(manifest, indent=2))
        archive = temp / 'recovery.tar'
        with tarfile.open(archive, 'w') as tar:
            tar.add(dump, arcname='public.dump')
            tar.add(temp / 'manifest.json', arcname='manifest.json')
        filename = f"{'fixture-' if fixture else ''}market-pulse-{time.time_ns()}.mpbackup"
        PHASE = 'encrypt'
        run(['node', str(ROOT / 'scripts/backup-envelope.mjs'), 'encrypt', str(archive), str(output / filename), str(recipient)])
        PHASE = 'complete'
        print(json.dumps({'encrypted_file': filename, 'fixture': fixture, 'verified_table_count': len(tables),
                          'restore_verified': True, 'scope': manifest['verification_scope']}))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Only fixed-vocabulary diagnostics, never raw exception text or DSNs.
        print('::error::' + safe_failure(error, PHASE)['message'], file=sys.stderr)
        sys.exit(1)
