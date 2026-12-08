
import logging
import os
from pathlib import Path
import threading

logger = logging.getLogger("receiptshield.auth")

import firebase_admin
from firebase_admin import auth
from firebase_admin import credentials
from firebase_admin.exceptions import FirebaseError

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

_FIREBASE_APP_LOCK = threading.Lock()


def get_firebase_app():
    """Initialize Firebase Admin once (thread-safe) and reuse the app."""

    try:
        return firebase_admin.get_app()
    except ValueError:
        pass

    with _FIREBASE_APP_LOCK:
        try:
            return firebase_admin.get_app()
        except ValueError:
            pass

        service_account_path = os.getenv("FIREBASE_SERVICE_ACCOUNT_PATH")
        project_id = os.getenv("FIREBASE_PROJECT_ID")

        options = {}
        if project_id:
            options["projectId"] = project_id

        if service_account_path:
            path = Path(service_account_path)

            if not path.is_file():
                logger.error("FIREBASE_SERVICE_ACCOUNT_PATH file does not exist")
                raise HTTPException(
                    status_code=503,
                    detail="Firebase service-account credentials are not configured.",
                )

            credential = credentials.Certificate(str(path))
            return firebase_admin.initialize_app(
                credential,
                options=options or None,
            )

        # Supports Application Default Credentials in deployed environments.
        try:
            return firebase_admin.initialize_app(options=options or None)
        except Exception:
            logger.exception("Firebase Admin initialization failed")
            raise HTTPException(
                status_code=503,
                detail="Firebase Admin authentication is not configured.",
            )


def verify_token(token: str) -> dict:
    """Verify a Firebase ID token and return its decoded claims."""

    app = get_firebase_app()

    try:
        return auth.verify_id_token(
            token,
            app=app,
            check_revoked=True
        )

    except (
        auth.InvalidIdTokenError,
        auth.ExpiredIdTokenError,
        auth.RevokedIdTokenError,
        auth.UserDisabledError,
        ValueError
    ):
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"}
        )

    except FirebaseError:
        logger.exception("Firebase token verification failed with FirebaseError")
        raise HTTPException(
            status_code=503,
            detail="Authentication service is temporarily unavailable."
        )


async def get_current_user(request: Request) -> dict:
    """
    FastAPI dependency:
    authenticate the request and return verified Firebase claims.
    """

    authorization = request.headers.get("Authorization", "")

    scheme, separator, token = authorization.partition(" ")

    if (
        not separator
        or scheme.lower() != "bearer"
        or not token.strip()
    ):
        raise HTTPException(
            status_code=401,
            detail="Authentication token is required.",
            headers={"WWW-Authenticate": "Bearer"}
        )

    claims = await run_in_threadpool(verify_token, token.strip())

    uid = claims.get("uid")

    if not uid:
        raise HTTPException(
            status_code=401,
            detail="Authentication token does not contain a valid user ID."
        )

    return claims
