"""End-to-end tests for Supabase storage, soft delete, restore, auto-purge, duplicates, audit log, ownership, and migration."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import io
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import uuid
from unittest.mock import patch

import cv2
from fastapi.testclient import TestClient
import httpx
import numpy as np
import psycopg

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "../..")))

from ai_engine.receipt_parser import parse_receipt
from backend import database, storage
from backend.auth import get_current_user
from backend.main import app


def _make_png_bytes(seed: int) -> bytes:
    img = np.zeros((110, 110, 3), dtype=np.uint8)
    for y in range(110):
        for x in range(110):
            img[y, x] = (
                (x * (seed + 9) + y * 5) % 255,
                (x * 3 + y * (seed + 4)) % 255,
                (y * 7 + seed * 13) % 255,
            )
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def _fixture(*, merchant: str, inv: str, total: float) -> dict:
    raw = {
        "merchant_name": merchant,
        "receipt_number": inv,
        "date": "2026-12-06",
        "currency": "INR",
        "currency_symbol": "₹",
        "currency_confidence": 0.98,
        "raw_text": f"{merchant}\nGSTIN 07AAACG1234F1Z5\nInv: {inv}\nTotal: ₹{total:.2f}",
        "subtotal": total,
        "tax": 0.0,
        "total": total,
        "items": [{"name": "Thali", "quantity": 1, "unit_price": total, "amount": total}],
        "confidence": {
            "merchant_name": 0.98,
            "receipt_number": 0.96,
            "date": 0.98,
            "currency": 0.98,
            "subtotal": 0.98,
            "tax": 0.97,
            "total": 0.99,
        },
        "tampering_analysis": {
            "status": "NO_VISUAL_ANOMALY_DETECTED",
            "composite_anomaly_score": 0.02,
            "indicators": {},
            "suspicious_regions": [],
            "analyzed_width": 110,
            "analyzed_height": 110,
        },
    }
    parsed = parse_receipt(raw)
    parsed["tampering_analysis"] = raw["tampering_analysis"]
    return parsed


def _cleanup(user_ids: list[str]) -> None:
    with database.get_connection() as conn:
        for uid in user_ids:
            rows = conn.execute(
                "SELECT receipt_id, stored_filename FROM receipts WHERE COALESCE(owner_uid, user_id) = %s",
                (uid,),
            ).fetchall()
            for r in rows:
                for key in (
                    r.get("stored_filename") or "",
                    storage.build_report_storage_key(uid, r["receipt_id"]),
                ):
                    if key:
                        try:
                            storage.delete_receipt_bytes(key)
                        except Exception:
                            pass
            conn.execute(
                "DELETE FROM duplicate_dismissals WHERE COALESCE(owner_uid, user_id) = %s",
                (uid,),
            )
            conn.execute(
                "DELETE FROM receipts WHERE COALESCE(owner_uid, user_id) = %s",
                (uid,),
            )


def run_tests() -> None:
    database.initialize_db()
    tag = uuid.uuid4().hex[:8]
    owner_uid = f"test-supa-owner-{tag}"
    other_uid = f"test-supa-other-{tag}"
    actor = {"uid": owner_uid, "email": f"{owner_uid}@example.com"}
    app.dependency_overrides[get_current_user] = lambda: actor
    client = TestClient(app)

    png_a = _make_png_bytes(seed=51)
    png_b = _make_png_bytes(seed=67)
    sha_a = hashlib.sha256(png_a).hexdigest()

    try:
        # 0. Health endpoints & startup self-check helpers (no secrets leaked)
        assert database.check_database_health() == (True, "ok")
        assert database.check_required_schema() == (True, "ok")
        assert storage.check_storage_health(run_roundtrip=True) == (True, "ok")
        api_h = client.get("/api/health")
        assert api_h.status_code == 200, api_h.text
        assert api_h.json() == {"status": "ok", "database": "ok", "storage": "ok"}

        with patch("backend.main.check_storage_health", return_value=(False, "mocked outage")):
            deg_h = client.get("/api/health")
            assert deg_h.status_code == 503
            assert deg_h.json() == {"status": "failed", "database": "ok", "storage": "failed"}

        with patch("backend.upload.save_receipt_bytes", side_effect=storage.StorageUnavailableError("Simulated upload outage")):
            fail_up = client.post(
                "/api/receipts/analyze",
                files={"file": ("outage.png", io.BytesIO(png_a), "image/png")},
            )
            assert fail_up.status_code == 503
            assert fail_up.json().get("request_id")
            assert fail_up.headers.get("X-Request-ID") == fail_up.json()["request_id"]

        # 1. Upload receipt A to REAL Supabase Storage + Postgres
        parsed_a = _fixture(merchant="Saffron Kitchen", inv=f"SK-{tag}-1", total=420.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed_a):
            res_a = client.post(
                "/api/receipts/analyze",
                files={"file": ("saffron.png", io.BytesIO(png_a), "image/png")},
            )
        assert res_a.status_code == 200, res_a.text
        body_a = res_a.json()
        rid_a = body_a["receipt_id"]
        assert "stored_filename" not in body_a
        assert "SUPABASE_SERVICE_ROLE_KEY" not in str(body_a)

        # Signed preview URL & signed report URL work over real Supabase Storage
        file_meta = client.get(f"/api/receipts/{rid_a}/file?format=json")
        assert file_meta.status_code == 200, file_meta.text
        signed_preview = file_meta.json()["signed_url"]
        assert file_meta.json()["expires_in"] == 300
        dl_preview = httpx.get(signed_preview, timeout=15)
        assert dl_preview.status_code == 200
        assert hashlib.sha256(dl_preview.content).hexdigest() == sha_a

        rep_meta = client.get(f"/api/receipts/{rid_a}/report?format=json")
        assert rep_meta.status_code == 200, rep_meta.text
        dl_rep = httpx.get(rep_meta.json()["signed_url"], timeout=15)
        assert dl_rep.status_code == 200 and dl_rep.content.startswith(b"%PDF-")

        # 2. Cross-user isolation: another user gets 403 on read, delete, restore, permanent, preview, report
        actor["uid"] = other_uid
        actor["email"] = f"{other_uid}@example.com"
        assert client.get(f"/api/receipts/{rid_a}").status_code == 403
        assert client.delete(f"/api/receipts/{rid_a}").status_code == 403
        assert client.post(f"/api/receipts/{rid_a}/restore").status_code == 403
        assert client.delete(f"/api/receipts/{rid_a}/permanent").status_code == 403
        assert client.get(f"/api/receipts/{rid_a}/file?format=json").status_code == 403
        assert client.get(f"/api/receipts/{rid_a}/report?format=json").status_code == 403
        # User B audit log cannot see User A entries
        other_audit = client.get("/api/audit")
        assert other_audit.status_code == 200
        assert all(it["owner_uid"] == other_uid for it in other_audit.json()["items"])

        actor["uid"] = owner_uid
        actor["email"] = f"{owner_uid}@example.com"

        # 3. Soft delete hides receipt everywhere (list, detail, stats, flagged, export)
        del_res = client.delete(f"/api/receipts/{rid_a}")
        assert del_res.status_code == 200, del_res.text
        assert del_res.json().get("purge_after")

        # Opening a deleted receipt still returns details + signed preview for the Deleted banner,
        # while report generation and active list/stats/export exclude it.
        del_detail = client.get(f"/api/receipts/{rid_a}")
        assert del_detail.status_code == 200 and del_detail.json().get("deleted_at") is not None
        assert del_detail.json().get("days_left", 0) >= 29
        assert client.get(f"/api/receipts/{rid_a}/file?format=json").status_code == 200
        assert client.get(f"/api/receipts/{rid_a}/report?format=json").status_code == 404
        assert client.get("/api/receipts").json() == []
        assert client.get("/api/stats").json()["receipts_checked"] == 0
        assert client.get("/api/dashboard/stats").json()["checked"] == 0
        assert rid_a not in client.get("/api/receipts/export").text

        trash_page = client.get("/api/receipts?status=deleted&page=1&page_size=15")
        assert trash_page.status_code == 200, trash_page.text
        trash_data = trash_page.json()
        assert trash_data["counts"]["deleted"] == 1
        assert trash_data["counts"]["all"] == 0
        assert trash_data["items"][0]["receipt_id"] == rid_a
        assert trash_data["items"][0]["days_left"] >= 29

        # 4. Upload identical bytes while A is in trash -> matches trashed receipt with matched_receipt_deleted=True
        parsed_a_dup = _fixture(merchant="Saffron Kitchen", inv=f"SK-{tag}-1", total=420.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed_a_dup):
            res_dup = client.post(
                "/api/receipts/analyze",
                files={"file": ("saffron_dup.png", io.BytesIO(png_a), "image/png")},
            )
        assert res_dup.status_code == 200, res_dup.text
        dup_body = res_dup.json()
        rid_dup = dup_body["receipt_id"]
        assert dup_body["duplicate_of"] == rid_a
        assert dup_body["verification"]["duplicate"]["exact_file"]["matched_receipt_deleted"] is True
        matches = dup_body["receipt"]["duplicate"]["matches"]
        assert matches and matches[0]["matched_receipt_deleted"] is True, matches

        # 5. Restore brings A back to active endpoints
        rest_res = client.post(f"/api/receipts/{rid_a}/restore")
        assert rest_res.status_code == 200, rest_res.text
        assert client.get(f"/api/receipts/{rid_a}").status_code == 200
        stats_after_restore = client.get("/api/dashboard/stats").json()
        assert stats_after_restore["checked"] == 1  # rid_a active; rid_dup excluded from checked as confirmed duplicate
        assert stats_after_restore["passed"] == 1
        assert stats_after_restore["rejected_as_duplicate"] == 1

        # 6. Manual decision + reopen write DECISION_MANUAL & REOPENED audit entries
        dec_res = client.post(
            f"/api/receipts/{rid_a}/decision",
            json={"decision": "rejected", "note": "Audit trail override test"},
        )
        assert dec_res.status_code == 200, dec_res.text
        reopen_res = client.post(f"/api/receipts/{rid_a}/decision/undo")
        assert reopen_res.status_code == 200, reopen_res.text

        # 7. Storage failure keeps DB row during permanent delete AND purge_expired
        assert client.delete(f"/api/receipts/{rid_a}").status_code == 200
        with patch(
            "backend.database.delete_receipt_bytes",
            side_effect=storage.StorageUnavailableError("Simulated storage outage"),
        ):
            fail_perm = client.delete(f"/api/receipts/{rid_a}/permanent")
            assert fail_perm.status_code == 503
            assert database.get_receipt_by_id(rid_a) is not None

            # Force purge_after into the past and run purge_expired while storage fails -> keeps row!
            with database.get_connection() as conn:
                conn.execute(
                    "UPDATE receipts SET purge_after = NOW() - INTERVAL '1 hour' WHERE receipt_id = %s",
                    (rid_a,),
                )
            purge_fail = database.purge_expired(batch_size=50)
            assert purge_fail["failed"] >= 1
            assert database.get_receipt_by_id(rid_a) is not None

        # Retry purge_expired with storage healthy -> removes object + DB row + writes PURGED audit entry
        purge_ok = database.purge_expired(batch_size=50)
        assert purge_ok["purged"] >= 1 and purge_ok["failed"] == 0, purge_ok
        assert database.get_receipt_by_id(rid_a) is None
        assert storage.read_receipt_bytes(storage.build_storage_key(owner_uid, rid_a, ".png")) is None

        # 8. Permanent delete on receipt B removes storage object + row + writes PERMANENTLY_DELETED
        parsed_b = _fixture(merchant="Lotus Bistro", inv=f"LB-{tag}-2", total=180.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed_b):
            res_b = client.post(
                "/api/receipts/analyze",
                files={"file": ("lotus.png", io.BytesIO(png_b), "image/png")},
            )
        rid_b = res_b.json()["receipt_id"]
        assert client.delete(f"/api/receipts/{rid_b}/permanent").status_code == 409  # must be trashed first
        assert client.delete(f"/api/receipts/{rid_b}").status_code == 200
        assert client.delete(f"/api/receipts/{rid_b}/permanent").status_code == 200
        assert database.get_receipt_by_id(rid_b) is None
        assert storage.read_receipt_bytes(storage.build_storage_key(owner_uid, rid_b, ".png")) is None

        # 9. Audit log persisted after purge & permanent delete; trigger blocks UPDATE/DELETE; no PII
        audit_res = client.get("/api/audit?page=1&page_size=50")
        assert audit_res.status_code == 200, audit_res.text
        audit_items = audit_res.json()["items"]
        actions_seen = {a["action"] for a in audit_items}
        assert {
            "UPLOADED",
            "DECISION_AUTO",
            "DECISION_MANUAL",
            "REOPENED",
            "DELETED",
            "RESTORED",
            "PURGED",
            "PERMANENTLY_DELETED",
        }.issubset(actions_seen), actions_seen

        # Confirm audit rows contain zero OCR raw_text or personal tokens, and carry sha256 + phash
        for entry in audit_items:
            assert "GSTIN" not in str(entry)
            assert isinstance(entry["reason_codes"], list)
            assert entry.get("file_hash_sha256")
            assert entry.get("perceptual_hash")
            assert entry.get("perceptual_hash_algo") == "dhash64_v1"

        # 10b. Re-upload permanently deleted exact file (png_b) -> soft +15 flag & needs_review, NEVER rejected
        parsed_b_re = _fixture(merchant="Lotus Bistro", inv=f"LB-{tag}-2B", total=180.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed_b_re):
            res_b_re = client.post(
                "/api/receipts/analyze",
                files={"file": ("lotus_reupload.png", io.BytesIO(png_b), "image/png")},
            )
        assert res_b_re.status_code == 200, res_b_re.text
        b_re = res_b_re.json()
        rid_b_re = b_re["receipt_id"]
        assert b_re["final_decision"] == "rejected", b_re
        assert b_re["system_decision"] == "rejected"
        assert b_re["decision_source"] == "system"
        assert b_re["duplicate_of"] == rid_b
        assert b_re["risk"]["score"] >= 40
        exact_entry = b_re["verification"]["duplicate"].get("exact_file") or {}
        assert exact_entry.get("status") == "MATCH", exact_entry
        assert exact_entry.get("permanently_deleted") is True
        dup_contract = (b_re.get("receipt") or {}).get("duplicate") or {}
        assert dup_contract.get("status") == "duplicate", dup_contract
        assert dup_contract.get("matches") and dup_contract["matches"][0]["permanently_deleted"] is True
        assert any(
            r.get("key") == "PREVIOUSLY_DELETED_DUPLICATE"
            and int(r.get("points") or 0) == 40
            and "Rejected: this exact file was uploaded before and permanently deleted on " in r.get("reason", "")
            for r in (b_re.get("decision_reasons") or [])
        ), b_re.get("decision_reasons")

        # Verify audit DECISION_AUTO recorded PREVIOUSLY_DELETED_DUPLICATE
        re_aud = client.get(f"/api/audit?receipt_id={rid_b_re}&action=DECISION_AUTO").json()
        assert re_aud["items"] and "PREVIOUSLY_DELETED_DUPLICATE" in re_aud["items"][0]["reason_codes"]

        # Verify receipts list (rejected & duplicates), stats, CSV export, and PDF report reflect it cleanly
        rej_list = client.get("/api/receipts?status=rejected&page=1&page_size=20").json()
        assert any(it["receipt_id"] == rid_b_re for it in rej_list["items"])
        dup_list = client.get("/api/receipts?status=duplicates&page=1&page_size=20").json()
        assert any(it["receipt_id"] == rid_b_re for it in dup_list["items"])
        st_b = client.get("/api/stats").json()
        assert st_b["rejected"] >= 1 and st_b["duplicates"] >= 1 and st_b["rejected_as_duplicate"] >= 1
        assert rid_b_re in client.get("/api/receipts/export?status=rejected").text
        pdf_meta = client.get(f"/api/receipts/{rid_b_re}/report?format=json")
        assert pdf_meta.status_code == 200 and httpx.get(pdf_meta.json()["signed_url"], timeout=15).content.startswith(b"%PDF-")

        # Cleanup exact reupload before testing visual similarity against permanently deleted audit row
        assert client.delete(f"/api/receipts/{rid_b_re}").status_code == 200
        assert client.delete(f"/api/receipts/{rid_b_re}/permanent").status_code == 200

        # Slightly tweak 1 corner pixel of png_b (new sha256, near-identical dHash >= 0.88) -> purged visual match stays needs_review
        arr_b_vis = cv2.imdecode(np.frombuffer(png_b, np.uint8), cv2.IMREAD_COLOR)
        arr_b_vis[0, 0] = (int(arr_b_vis[0, 0, 0]) ^ 1, int(arr_b_vis[0, 0, 1]), int(arr_b_vis[0, 0, 2]))
        ok_vis, buf_vis = cv2.imencode(".png", arr_b_vis)
        assert ok_vis
        png_b_vis = buf_vis.tobytes()
        assert hashlib.sha256(png_b_vis).hexdigest() != hashlib.sha256(png_b).hexdigest()

        parsed_b_vis = _fixture(merchant="Lotus Bistro Vis", inv=f"LB-{tag}-2VIS", total=181.0)
        with patch("backend.main.analyze_receipt_file", return_value=parsed_b_vis):
            res_b_vis = client.post(
                "/api/receipts/analyze",
                files={"file": ("lotus_vis.png", io.BytesIO(png_b_vis), "image/png")},
            )
        assert res_b_vis.status_code == 200, res_b_vis.text
        b_vis = res_b_vis.json()
        rid_b_vis = b_vis["receipt_id"]
        assert b_vis["final_decision"] == "needs_review", b_vis
        vis_entry = b_vis["verification"]["duplicate"].get("visual_similarity") or {}
        assert vis_entry.get("status") in {"MATCH", "POTENTIAL_MATCH"}, vis_entry
        assert vis_entry.get("permanently_deleted") is True, vis_entry
        assert any(
            "permanently deleted" in str(r.get("reason", "")).lower()
            for r in (b_vis.get("decision_reasons") or [])
        ), b_vis.get("decision_reasons")

        assert client.delete(f"/api/receipts/{rid_b_vis}").status_code == 200
        assert client.delete(f"/api/receipts/{rid_b_vis}/permanent").status_code == 200

        # 10c. Bulk restore & bulk permanent delete with partial failures, storage outage, & ownership checks
        bulk_rids = []
        for idx_b in range(3):
            pb = _fixture(merchant=f"Bulk Cafe {idx_b}", inv=f"BLK-{tag}-{idx_b}", total=110.0 + idx_b)
            with patch("backend.main.analyze_receipt_file", return_value=pb):
                rb = client.post(
                    "/api/receipts/analyze",
                    files={"file": (f"bulk_{idx_b}.png", io.BytesIO(_make_png_bytes(seed=40 + idx_b)), "image/png")},
                )
            assert rb.status_code == 200
            bulk_rids.append(rb.json()["receipt_id"])
        br1, br2, br3_active = bulk_rids

        actor["uid"] = other_uid
        with patch("backend.main.analyze_receipt_file", return_value=_fixture(merchant="Other", inv="OTH-1", total=99.0)):
            r_oth = client.post(
                "/api/receipts/analyze",
                files={"file": ("oth.png", io.BytesIO(_make_png_bytes(seed=77)), "image/png")},
            )
            other_rid = r_oth.json()["receipt_id"]
        assert client.delete(f"/api/receipts/{other_rid}").status_code == 200
        actor["uid"] = owner_uid

        assert client.delete(f"/api/receipts/{br1}").status_code == 200
        assert client.delete(f"/api/receipts/{br2}").status_code == 200

        # Max 100 IDs check
        assert client.post("/api/receipts/bulk-restore", json={"ids": ["x"] * 101}).status_code == 422
        assert client.post("/api/receipts/bulk-permanent-delete", json={"ids": ["x"] * 101}).status_code == 422

        # Bulk restore partial failures (br1, br2 succeed; br3_active not in trash; other_rid 403; bogus 404)
        brest = client.post(
            "/api/receipts/bulk-restore",
            json={"ids": [br1, br2, br3_active, other_rid, "nonexistent-bulk-id"]},
        )
        assert brest.status_code == 200, brest.text
        brest_data = brest.json()
        assert brest_data["succeeded"] == 2 and brest_data["failed"] == 3, brest_data
        by_b_res = {it["receipt_id"]: it for it in brest_data["results"]}
        assert by_b_res[br1]["status"] == "restored" and by_b_res[br2]["status"] == "restored"
        assert by_b_res[br3_active]["status"] == "failed" and by_b_res[other_rid]["status"] == "failed"

        # Soft delete br1 & br2 again, then fail storage removal on br1 ONLY while br2 succeeds
        assert client.delete(f"/api/receipts/{br1}").status_code == 200
        assert client.delete(f"/api/receipts/{br2}").status_code == 200
        real_del_bytes = database.delete_receipt_bytes
        def _fail_only_br1(key: str):
            if br1 in key:
                raise storage.StorageUnavailableError("Simulated partial storage failure")
            return real_del_bytes(key)

        with patch("backend.database.delete_receipt_bytes", side_effect=_fail_only_br1):
            bdel = client.post(
                "/api/receipts/bulk-permanent-delete",
                json={"ids": [br1, br2, br3_active, other_rid]},
            )
        assert bdel.status_code == 200, bdel.text
        bdel_data = bdel.json()
        assert bdel_data["succeeded"] == 1 and bdel_data["failed"] == 3, bdel_data
        by_b_del = {it["receipt_id"]: it for it in bdel_data["results"]}
        assert by_b_del[br2]["status"] == "deleted" and database.get_receipt_by_id(br2) is None
        assert by_b_del[br1]["status"] == "failed" and database.get_receipt_by_id(br1) is not None
        assert database.get_receipt_by_id(other_rid) is not None

        # Finish clean permanent delete on br1 & br3_active + other_rid
        assert client.post("/api/receipts/bulk-permanent-delete", json={"ids": [br1]}).json()["succeeded"] == 1
        assert client.delete(f"/api/receipts/{br3_active}").status_code == 200
        assert client.delete(f"/api/receipts/{br3_active}/permanent").status_code == 200
        actor["uid"] = other_uid
        assert client.delete(f"/api/receipts/{other_rid}/permanent").status_code == 200
        actor["uid"] = owner_uid

        # 10c. Audit filter + CSV export + cross-user isolation
        filt_res = client.get(f"/api/audit?action=PERMANENTLY_DELETED&q={rid_b[:8]}")
        assert filt_res.status_code == 200
        assert len(filt_res.json()["items"]) == 1
        assert filt_res.json()["items"][0]["receipt_id"] == rid_b

        csv_exp = client.get("/api/audit/export?action=PERMANENTLY_DELETED")
        assert csv_exp.status_code == 200 and "text/csv" in csv_exp.headers.get("content-type", "")
        assert rid_b in csv_exp.text

        actor["uid"] = other_uid
        other_filtered = client.get(f"/api/audit?receipt_id={rid_b}")
        assert other_filtered.status_code == 200 and other_filtered.json()["total"] == 0
        other_csv = client.get(f"/api/audit/export?receipt_id={rid_b}")
        assert other_csv.status_code == 200 and rid_b not in other_csv.text
        actor["uid"] = owner_uid

        # Direct Postgres UPDATE and DELETE on audit_log must fail via trigger
        first_audit_id = audit_items[0]["id"]
        with database.get_connection() as conn:
            for bad_sql, params in (
                ("UPDATE audit_log SET action = %s WHERE id = %s", ("UPLOADED", first_audit_id)),
                ("DELETE FROM audit_log WHERE id = %s", (first_audit_id,)),
            ):
                blocked = False
                try:
                    conn.execute(bad_sql, params)
                except psycopg.Error:
                    blocked = True
                assert blocked, f"Expected audit_log mutation to fail: {bad_sql}"

        # 10. Migration script rejects rows with missing UID when MIGRATION_OWNER_UID is unset
        with tempfile.TemporaryDirectory() as tmpd:
            tmp_path = Path(tmpd)
            sq_path = tmp_path / "missing_uid.db"
            orig_dir = tmp_path / "originals"
            orig_dir.mkdir()
            sq = sqlite3.connect(str(sq_path))
            sq.execute(
                """
                CREATE TABLE receipts (
                    receipt_id TEXT PRIMARY KEY, user_id TEXT, original_filename TEXT,
                    stored_filename TEXT, file_type TEXT, file_size INTEGER, sha256 TEXT,
                    created_at TEXT
                )
                """
            )
            sq.execute(
                "INSERT INTO receipts VALUES ('r-no-uid', '', 'x.png', 'x.png', 'image/png', 10, 'abc', '2026-12-01T00:00:00Z')"
            )
            sq.commit()
            sq.close()
            env = {k: v for k, v in os.environ.items() if k != "MIGRATION_OWNER_UID"}
            proc = subprocess.run(
                [
                    sys.executable,
                    "backend/scripts/migrate_local_to_supabase.py",
                    "--dry-run",
                    "--sqlite-path",
                    str(sq_path),
                    "--originals-dir",
                    str(orig_dir),
                ],
                env=env,
                capture_output=True,
                text=True,
            )
            assert proc.returncode == 1, proc.stderr
            assert "MIGRATION_OWNER_UID" in proc.stderr

        # Clean up duplicate receipt uploaded during step 4
        assert client.delete(f"/api/receipts/{rid_dup}").status_code == 200
        assert client.delete(f"/api/receipts/{rid_dup}/permanent").status_code == 200

        print("PASS: test_supabase_trash_and_audit")
    finally:
        app.dependency_overrides.clear()
        _cleanup([owner_uid, other_uid])


if __name__ == "__main__":
    run_tests()
