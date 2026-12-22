"""Copy the existing SQLite ledger into the PostgreSQL database in DATABASE_URL."""

import os
import sqlite3
import sys

import psycopg


TABLES = ('groups', 'members', 'sessions', 'entries', 'shares', 'reminders')


def main():
    database_url = os.environ.get('DATABASE_URL')
    if not database_url:
        raise SystemExit('Set DATABASE_URL to the Railway PostgreSQL connection URL first.')

    sqlite_path = os.environ.get('ROOMTAB_DB', 'roomtab.sqlite3')
    source = sqlite3.connect(sqlite_path)
    source.row_factory = sqlite3.Row
    target = psycopg.connect(database_url)
    try:
        with target.cursor() as cursor:
            cursor.execute('ALTER TABLE members ADD COLUMN IF NOT EXISTS upi_id TEXT')
            for table in TABLES:
                if table == 'reminders' and not source.execute(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reminders'"
                ).fetchone():
                    continue
                order = ''
                if table == 'members' and any(column['name'] == 'account_id' for column in source.execute('PRAGMA table_info(members)')):
                    order = ' ORDER BY account_id IS NOT NULL, id'
                rows = source.execute(f'SELECT * FROM {table}{order}').fetchall()
                if not rows:
                    continue
                columns = [column for column in rows[0].keys() if table != 'members' or column != 'reminder_seen']
                names = ', '.join(columns)
                placeholders = ', '.join(['%s'] * len(columns))
                cursor.executemany(
                    f'INSERT INTO {table} ({names}) VALUES ({placeholders}) ON CONFLICT DO NOTHING',
                    [tuple(row[column] for column in columns) for row in rows],
                )
                print(f'{table}: copied {len(rows)} row(s)')
            for table in ('groups', 'members', 'entries'):
                cursor.execute(
                    "SELECT setval(pg_get_serial_sequence(%s, 'id'), COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM "
                    + table,
                    (table,),
                )
        target.commit()
    except Exception:
        target.rollback()
        raise
    finally:
        source.close()
        target.close()


if __name__ == '__main__':
    try:
        main()
    except psycopg.Error as error:
        print(f'PostgreSQL error: {error}', file=sys.stderr)
        raise SystemExit(1) from error
