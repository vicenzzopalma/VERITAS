"""Confere um whaticket.sqlite restaurado: integridade, contagens e hash contra o manifesto do snapshot.

Uso: python restore_check.py <pasta veritas-snap restaurada> [live_counts.json]
Sai com código 0 se tudo bate. Imprime JSON (sem segredos).
"""
import hashlib, json, os, sqlite3, sys

snap = sys.argv[1]
live = json.load(open(sys.argv[2], encoding="utf-8")) if len(sys.argv) > 2 and os.path.exists(sys.argv[2]) else {}
man = json.load(open(os.path.join(snap, "manifest.json"), encoding="utf-8"))
db = os.path.join(snap, "db", "whaticket.sqlite")

h = hashlib.sha256()
with open(db, "rb") as f:
    for b in iter(lambda: f.read(1 << 20), b""):
        h.update(b)

c = sqlite3.connect("file:%s?mode=ro" % db.replace("\\", "/"), uri=True)
qc = c.execute("pragma quick_check").fetchone()[0]
got = {t: c.execute("select count(*) from %s" % t).fetchone()[0] for t in ("Messages", "Tickets", "Contacts")}
got["max_message_created"] = c.execute("select max(createdAt) from Messages").fetchone()[0]
c.close()

exp = man["snapshot_counts"]
res = {
    "snapshot_utc": man["utc"],
    "quick_check": qc,
    "sha256_ok": h.hexdigest() == man["files"]["whaticket.sqlite"]["sha256"],
    "restored": got,
    "manifest": {k: exp[k] for k in ("Messages", "Tickets", "Contacts")},
    "counts_match_manifest": all(got[k] == exp[k] for k in ("Messages", "Tickets", "Contacts")),
}
if live:
    res["production_now"] = {"messages": live.get("messages"), "tickets": live.get("tickets")}
    res["delta_since_snapshot"] = {
        "messages": (live.get("messages") or 0) - got["Messages"],
        "tickets": (live.get("tickets") or 0) - got["Tickets"],
    }
res["ok"] = qc == "ok" and res["sha256_ok"] and res["counts_match_manifest"]
print(json.dumps(res, ensure_ascii=False, indent=1, default=str))
sys.exit(0 if res["ok"] else 1)
