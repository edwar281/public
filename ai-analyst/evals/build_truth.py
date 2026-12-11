"""Computes the answer key for the eval questions.

Each question in questions.json carries the SQL that answers it. This script runs that SQL with DuckDB
against the same Parquet tables the agent queries in the browser, and writes the results to truth.json.
Run it again whenever the data is rebuilt:

    python evals/build_truth.py data/parquet evals/questions.json evals/truth.json
"""
import json
import math
import sys

import duckdb

TABLES = ["counties", "county_quarterly", "area_quarterly", "disruptions"]


def clean(v):
    """JSON-friendly values: plain floats rounded to 6 places, no NaN."""
    if v is None:
        return None
    if hasattr(v, "item"):
        v = v.item()
    if isinstance(v, float):
        return None if math.isnan(v) else round(v, 6)
    return v


def main(parquet_dir, questions_path, out_path):
    con = duckdb.connect()
    for t in TABLES:
        con.execute(f"CREATE VIEW {t} AS SELECT * FROM read_parquet('{parquet_dir}/{t}.parquet')")
    questions = json.load(open(questions_path))["questions"]
    truth = {}
    for q in questions:
        if not q.get("truth_sql"):
            truth[q["id"]] = {"rows": []}
            continue
        cur = con.execute(q["truth_sql"])
        cols = [d[0] for d in cur.description]
        rows = [{c: clean(v) for c, v in zip(cols, r)} for r in cur.fetchall()]
        if not rows or any(v is None for r in rows for v in r.values()):
            sys.exit(f"{q['id']}: the answer key came back empty: {rows}")
        truth[q["id"]] = {"rows": rows}
        print(f"{q['id']:<26} {rows}")
    with open(out_path, "w") as f:
        json.dump(truth, f, indent=1)
        f.write("\n")
    print(f"Wrote {len(truth)} answers to {out_path}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
