import asyncio
import json
import time
import hashlib
import hmac
import re
import requests
import secrets
import base64
from io import BytesIO
import qrcode
from qrcode.image.svg import SvgPathImage
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from dotenv import load_dotenv
from pathlib import Path
from collections import defaultdict, deque
from typing import Literal
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

import os
import uuid
import logging
import math
import secrets
from datetime import date, datetime, timezone, timedelta
from zoneinfo import ZoneInfo
import calendar
from typing import List, Optional, Dict


import bcrypt
import jwt
from fastapi import FastAPI, APIRouter, HTTPException, Depends, Request, Query, WebSocket, WebSocketDisconnect
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
from redis.asyncio import Redis
from pydantic import BaseModel, Field, EmailStr
try:
    from pywebpush import webpush, WebPushException
except ImportError:  # Push remains optional until pywebpush is installed.
    webpush = None
    WebPushException = Exception

# ---- DB / Redis ----
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

# Redis is optional during initial rollout. MongoDB remains the source of truth.
# Set REDIS_URL when a Redis service has been provisioned.
REDIS_URL = os.environ.get("REDIS_URL", "").strip()
redis_client: Optional[Redis] = None
redis_status = "disabled" if not REDIS_URL else "not_connected"


async def connect_redis() -> None:
    """Connect and verify Redis without preventing the app from starting."""
    global redis_client, redis_status

    if not REDIS_URL:
        redis_status = "disabled"
        logger.info("Redis is not configured; continuing without Redis")
        return

    candidate = None
    try:
        candidate = Redis.from_url(
            REDIS_URL,
            decode_responses=True,
            socket_connect_timeout=3,
            socket_timeout=3,
            health_check_interval=30,
        )
        await asyncio.wait_for(candidate.ping(), timeout=5)
        redis_client = candidate
        redis_status = "connected"
        logger.info("Redis connection established")
    except Exception:
        redis_status = "unavailable"
        if candidate is not None:
            try:
                await candidate.aclose()
            except Exception:
                logger.debug("Could not close failed Redis connection", exc_info=True)
        redis_client = None
        logger.exception("Redis is configured but unavailable; app will continue without Redis")


async def close_redis() -> None:
    """Close the Redis connection pool during application shutdown."""
    global redis_client, redis_status

    if redis_client is not None:
        try:
            await redis_client.aclose()
        except Exception:
            logger.exception("Error while closing Redis connection")
        finally:
            redis_client = None
    redis_status = "disabled" if not REDIS_URL else "unavailable"


async def get_dashboard_cache(cache_name: str):
    """Read a dashboard response from Redis; return None on miss/unavailability."""
    if redis_client is None:
        return None
    try:
        raw = await redis_client.get(f"sadda_adda:dashboard:{db.name}:{cache_name}")
        return json.loads(raw) if raw else None
    except Exception:
        logger.warning("Dashboard cache read failed for %s; using MongoDB", cache_name, exc_info=True)
        return None


async def set_dashboard_cache(cache_name: str, payload: dict, ttl_seconds: int) -> None:
    """Cache a dashboard response without making Redis a request dependency."""
    if redis_client is None:
        return
    try:
        await redis_client.setex(
            f"sadda_adda:dashboard:{db.name}:{cache_name}",
            ttl_seconds,
            json.dumps(payload, default=str, separators=(",", ":")),
        )
    except Exception:
        logger.warning("Dashboard cache write failed for %s", cache_name, exc_info=True)


# Shared short-lived cache for stable application reference data. MongoDB remains
# authoritative; callers must handle a miss or Redis failure by reading MongoDB.
def _app_cache_key(namespace: str, cache_name: str = "default") -> str:
    safe_namespace = str(namespace).strip().lower().replace(" ", "_")
    safe_name = str(cache_name).strip().lower().replace(" ", "_")
    return f"sadda_adda:app:{db.name}:{safe_namespace}:{safe_name}"


# Financial report cache entries use a namespace generation. A single Lua call
# reads/writes the generation-specific key, keeping cache access to one Redis
# round trip while allowing invalidation with one INCR (no keyspace scan).
_FINANCIAL_CACHE_GET_LUA = """
local generation = redis.call('GET', KEYS[1]) or '0'
return redis.call('GET', ARGV[1] .. generation .. ':' .. ARGV[2])
"""
_FINANCIAL_CACHE_SET_LUA = """
local generation = redis.call('GET', KEYS[1]) or '0'
return redis.call('SET', ARGV[1] .. generation .. ':' .. ARGV[2], ARGV[3], 'EX', ARGV[4])
"""


def _financial_cache_generation_key() -> str:
    return f"sadda_adda:app:{db.name}:financial_reports:generation"


def _financial_cache_prefix() -> str:
    return f"sadda_adda:app:{db.name}:financial_reports:"


async def get_app_cache(namespace: str, cache_name: str = "default"):
    if redis_client is None:
        return None
    try:
        if namespace == "financial_reports":
            raw = await redis_client.eval(
                _FINANCIAL_CACHE_GET_LUA, 1, _financial_cache_generation_key(),
                _financial_cache_prefix(), str(cache_name),
            )
        else:
            raw = await redis_client.get(_app_cache_key(namespace, cache_name))
        return json.loads(raw) if raw is not None else None
    except Exception:
        logger.warning("Application cache read failed for %s/%s; using MongoDB", namespace, cache_name, exc_info=True)
        return None


async def set_app_cache(namespace: str, payload, ttl_seconds: int, cache_name: str = "default") -> None:
    if redis_client is None:
        return
    try:
        serialized = json.dumps(payload, default=str, separators=(",", ":"))
        ttl = max(1, int(ttl_seconds))
        if namespace == "financial_reports":
            await redis_client.eval(
                _FINANCIAL_CACHE_SET_LUA, 1, _financial_cache_generation_key(),
                _financial_cache_prefix(), str(cache_name), serialized, ttl,
            )
        else:
            await redis_client.setex(_app_cache_key(namespace, cache_name), ttl, serialized)
    except Exception:
        logger.warning("Application cache write failed for %s/%s", namespace, cache_name, exc_info=True)


async def invalidate_app_cache(namespace: str, cache_name: str = "default") -> None:
    if redis_client is None:
        return
    try:
        await redis_client.delete(_app_cache_key(namespace, cache_name))
    except Exception:
        logger.warning("Application cache invalidation failed for %s/%s", namespace, cache_name, exc_info=True)


async def invalidate_app_cache_namespace(namespace: str) -> None:
    """Invalidate a namespace without scanning Redis keys."""
    if redis_client is None:
        return
    started = time.perf_counter()
    try:
        if namespace == "financial_reports":
            # Existing entries become unreachable immediately. Their TTLs clean
            # them up naturally; other namespaces and clubs are untouched.
            await redis_client.incr(_financial_cache_generation_key())
        else:
            # Preserve existing semantics for namespaces not yet migrated.
            pattern = _app_cache_key(namespace, "*")
            keys = [key async for key in redis_client.scan_iter(match=pattern, count=200)]
            if keys:
                await redis_client.delete(*keys)
    except Exception:
        logger.warning("Application cache namespace invalidation failed for %s", namespace, exc_info=True)
    finally:
        if namespace == "financial_reports":
            logger.info(
                "SESSION_END_SUBTIMING operation=financial_cache namespace=%s strategy=generation_bump total_ms=%.2f",
                namespace, (time.perf_counter() - started) * 1000,
            )

def _credit_cache_name(*parts) -> str:
    raw = json.dumps(parts, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()

JWT_SECRET = os.environ['JWT_SECRET']
JWT_ALG = "HS256"
VAPID_PUBLIC_KEY = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
VAPID_PRIVATE_KEY = os.environ.get("VAPID_PRIVATE_KEY", "").strip()
VAPID_CLAIMS_EMAIL = os.environ.get("VAPID_CLAIMS_EMAIL", "mailto:admin@example.com").strip()
CLUB_NAME = os.environ.get('CLUB_NAME', 'Sadda Adda Snooker')
try:
    CLUB_TIMEZONE = ZoneInfo(os.environ.get('CLUB_TIMEZONE', 'Asia/Kolkata'))
except Exception:
    CLUB_TIMEZONE = ZoneInfo('Asia/Kolkata')

app = FastAPI(title="Sadda Adda Snooker API")
api = APIRouter(prefix="/api")
security = HTTPBearer(auto_error=False)

import logging
import time

logger = logging.getLogger("api_timing")

async def ensure_performance_indexes():
    # Session list and dashboard filters. Keep these compound indexes aligned
    # with the equality filters used by the high-frequency endpoints.
    await db.sessions.create_index(
        [("status", 1), ("start_time", 1)],
        name="idx_sessions_status_start_time",
    )
    await db.sessions.create_index(
        [("status", 1), ("game_type", 1)],
        name="idx_sessions_status_game_type",
    )

    # The staff UI checks pending QR orders frequently and sorts oldest first.
    # This avoids repeatedly scanning/sorting the full QR-order collection.
    await db.qr_snack_orders.create_index(
        [("status", 1), ("created_at", 1)],
        name="idx_qr_snack_orders_status_created_at",
    )

    # The snacks screen sorts the complete catalogue by name on each load.
    # Use MongoDB's default index name to remain compatible with an existing
    # equivalent name_1 index.
    await db.snacks.create_index("name")

    # Dashboard membership revenue filters by source type and date together.
    await db.payments.create_index(
        [("source_type", 1), ("created_at", 1)],
        name="idx_payments_source_type_created_at",
    )

    # Reports repeatedly filter completed sessions and food orders by date.
    await db.sessions.create_index(
        [("status", 1), ("ended_at", 1)],
        name="idx_sessions_status_ended_at",
    )
    await db.food_orders.create_index(
        [("status", 1), ("paid_at", 1)],
        name="idx_food_orders_status_paid_at",
    )
    await db.food_orders.create_index(
        [("billing_type", 1), ("created_at", 1)],
        name="idx_food_orders_billing_type_created_at",
    )
    await db.customer_credit_invoices.create_index(
        [("created_at", 1)],
        name="idx_customer_credit_invoices_created_at",
    )

    # No-show processing finds active sessions by their linked PS5 booking.
    await db.sessions.create_index(
        [("status", 1), ("ps5_booking_id", 1)]
    )

    # PS5 booking lookups use time-overlap filters rather than loading all
    # confirmed bookings and filtering them in Python.
    await db.ps5_bookings.create_index(
        [("table_id", 1), ("status", 1), ("start_at", 1)]
    )
    await db.ps5_bookings.create_index(
        [("membership_id", 1), ("status", 1), ("start_at", 1)]
    )
    # The bookings screen filters by status and minimum end time.
    await db.ps5_bookings.create_index(
        [("status", 1), ("end_at", 1)]
    )

    # Credit ledger pages repeatedly filter by customer and sort newest-first.
    # Separate indexes support customer ledgers, filtered transaction lists,
    # and the global recent-receipts/overview queries.
    await db.customer_ledger.create_index(
        [("customer_id", 1), ("created_at", -1)],
        name="idx_customer_ledger_customer_date",
    )
    await db.customer_ledger.create_index(
        [("type", 1), ("created_at", -1)],
        name="idx_customer_ledger_type_date",
    )
    await db.customer_ledger.create_index(
        [("created_at", -1)],
        name="idx_customer_ledger_created",
    )

    # Customer invoice history is always scoped to one customer and sorted
    # newest-first on the customer detail page.
    await db.customer_credit_invoices.create_index(
        [("customer_id", 1), ("created_at", -1)],
        name="idx_credit_invoices_customer_created",
    )

    # Expense reports filter by date range; recurring-expense screens filter
    # active rules. These indexes avoid full collection scans as records grow.
    # Reuse MongoDB's existing default date_1 index instead of creating
    # an equivalent index under a conflicting custom name.
    await db.expenses.create_index("date")
    await db.recurring_expenses.create_index(
        [("active", 1)],
        name="idx_recurring_expenses_active",
    )

    # Membership listing and admin overview filter active memberships and
    # present the newest records first.
    await db.memberships.create_index(
        [("status", 1), ("created_at", -1)],
        name="idx_memberships_status_created",
    )

@app.middleware("http")
async def log_request_duration(request, call_next):
    start = time.perf_counter()

    response = await call_next(request)

    elapsed_ms = (time.perf_counter() - start) * 1000

    logger.info(
        "API_TIMING method=%s path=%s status=%s duration_ms=%.2f",
        request.method,
        request.url.path,
        response.status_code,
        elapsed_ms,
    )

    return response




# ---- Helpers ----
def hash_password(p: str) -> str:
    return bcrypt.hashpw(p.encode(), bcrypt.gensalt()).decode()

def verify_password(p: str, h: str) -> bool:
    try:
        return bcrypt.checkpw(p.encode(), h.encode())
    except Exception:
        return False


def validate_password_strength(password: str):
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long")
    if not any(char.isalpha() for char in password):
        raise HTTPException(status_code=400, detail="Password must contain at least one letter")
    if not any(char.isdigit() for char in password):
        raise HTTPException(status_code=400, detail="Password must contain at least one number")
    if not any(not char.isalnum() for char in password):
        raise HTTPException(status_code=400, detail="Password must contain at least one symbol")


def create_token(user_id: str, email: str, role: str, days: int = 7) -> str:
    payload = {
        "sub": user_id, "email": email, "role": role,
        "exp": datetime.now(timezone.utc) + timedelta(days=days),
        "type": "access",
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALG)

def now_utc():
    return datetime.now(timezone.utc)

def local_now():
    return now_utc().astimezone(CLUB_TIMEZONE)


def local_day_range(day=None):
    day = day or local_now().date()

    start_local = datetime.combine(
        day,
        datetime.min.time(),
        tzinfo=CLUB_TIMEZONE
    )

    end_local = start_local + timedelta(days=1)

    return (
        start_local.astimezone(timezone.utc),
        end_local.astimezone(timezone.utc)
    )

def iso(dt: datetime) -> str:
    return dt.isoformat()


# ---- Fixed-block game timer billing (PS5 has no per-minute overtime) ----
GAME_DURATION_OPTIONS = {
    "snooker": [30, 60],
    "mini_snooker": [30, 60],
    "pool": [30, 60],
    "ps5": [30, 60, 90, 120],
}

DEFAULT_GAME_PRICING = {
    "snooker": {"players": {"2": 170, "3": 170, "4": 180, "5": 220, "6": 260}, "extra_minute": 5},
    "mini_snooker": {"players": {"2": 110, "3": 120, "4": 130, "5": 140, "6": 150}, "extra_minute": 5},
    "pool": {"package_30": 130, "package_60": 250},
    "ps5": {
        "package_30": {"1": 65, "2": 100, "3": 150, "4": 185},
        "package_60": {"1": 129, "2": 199, "3": 299, "4": 369},
    },
    "rd_price": 20,
}

def _default_game_configs():
    configs = {}
    for game, player_rows in {
        "snooker": {str(n): {"per_minute": 5, "per_hour": float(DEFAULT_GAME_PRICING["snooker"]["players"][str(n)]) * 2, "billing_unit": "hour"} for n in range(2, 7)},
        "mini_snooker": {str(n): {"per_minute": 5, "per_hour": float(DEFAULT_GAME_PRICING["mini_snooker"]["players"][str(n)]) * 2, "billing_unit": "hour"} for n in range(2, 7)},
        "pool": {str(n): {"per_minute": 4, "per_hour": 240, "billing_unit": "hour"} for n in range(1, 7)},
        "ps5": {str(n): {"per_minute": round(float(DEFAULT_GAME_PRICING["ps5"]["package_60"][str(n)]) / 60, 2), "per_hour": float(DEFAULT_GAME_PRICING["ps5"]["package_60"][str(n)]), "billing_unit": "hour"} for n in range(1, 5)},
    }.items():
        if game in ("snooker", "mini_snooker"):
            durations = [30, 60]
            prices = {str(n): {"30": float(DEFAULT_GAME_PRICING[game]["players"][str(n)]), "60": float(DEFAULT_GAME_PRICING[game]["players"][str(n)]) + 30 * float(DEFAULT_GAME_PRICING[game]["extra_minute"])} for n in range(2, 7)}
        elif game == "pool":
            durations = [30, 60]
            prices = {str(n): {"30": float(DEFAULT_GAME_PRICING["pool"]["package_30"]), "60": float(DEFAULT_GAME_PRICING["pool"]["package_60"])} for n in range(1, 7)}
        else:
            durations = [30, 60, 90, 120, 180, 240, 300, 360]
            prices = {}
            for n in range(1, 5):
                p30 = float(DEFAULT_GAME_PRICING["ps5"]["package_30"][str(n)])
                p60 = float(DEFAULT_GAME_PRICING["ps5"]["package_60"][str(n)])
                prices[str(n)] = {str(duration): round((duration // 60) * p60 + (p30 if duration % 60 else 0), 2) for duration in durations}
        configs[game] = {"enabled_modes": ["time_based", "fixed_duration"], "time_based": {"players": player_rows}, "fixed_duration": {"durations": durations, "prices": prices}}
    return configs


def _normalize_game_configs(raw):
    defaults = _default_game_configs()
    if not isinstance(raw, dict):
        return defaults
    normalized = {}
    for game, fallback in defaults.items():
        item = raw.get(game) if isinstance(raw.get(game), dict) else {}
        modes = item.get("enabled_modes", fallback["enabled_modes"])
        if not isinstance(modes, list) or not modes or any(mode not in ("time_based", "fixed_duration") for mode in modes):
            raise HTTPException(status_code=400, detail=f"Select at least one valid pricing mode for {game}")
        time_data = item.get("time_based") if isinstance(item.get("time_based"), dict) else {}
        player_rows = time_data.get("players") if isinstance(time_data.get("players"), dict) else {}
        normalized_rows = {}
        # If a matrix was explicitly saved, its player rows are the source of truth.
        # This allows owners to remove player counts instead of defaults silently restoring them.
        source_rows = player_rows if isinstance(item.get("time_based"), dict) and isinstance(item.get("time_based", {}).get("players"), dict) else fallback["time_based"]["players"]
        for player, row in source_rows.items():
            try:
                n = int(player)
                per_minute = float(row.get("per_minute", 0))
                per_hour = float(row.get("per_hour", 0))
                unit = str(row.get("billing_unit", "hour"))
            except (TypeError, ValueError, AttributeError):
                raise HTTPException(status_code=400, detail=f"Invalid time-based rate for {game}, {player} players")
            if n < 1 or n > 20 or per_minute < 0 or per_hour < 0 or unit not in ("minute", "hour"):
                raise HTTPException(status_code=400, detail=f"Invalid time-based rate for {game}, {player} players")
            normalized_rows[str(n)] = {"per_minute": per_minute, "per_hour": per_hour, "billing_unit": unit}
        if not normalized_rows:
            raise HTTPException(status_code=400, detail=f"Configure at least one player count for {game}")
        fixed = item.get("fixed_duration") if isinstance(item.get("fixed_duration"), dict) else {}
        durations = fixed.get("durations", fallback["fixed_duration"]["durations"])
        try:
            durations = sorted({int(x) for x in durations})
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail=f"Invalid fixed durations for {game}")
        if not durations or any(x < 1 or x > 1440 for x in durations):
            raise HTTPException(status_code=400, detail=f"Add at least one valid fixed duration for {game}")
        raw_prices = fixed.get("prices") if isinstance(fixed.get("prices"), dict) else {}
        prices = {}
        for player in normalized_rows:
            row = raw_prices.get(player, fallback["fixed_duration"]["prices"].get(player, {}))
            if not isinstance(row, dict): row = {}
            prices[player] = {}
            for duration in durations:
                try: amount = float(row.get(str(duration), 0))
                except (TypeError, ValueError): raise HTTPException(status_code=400, detail=f"Invalid fixed price for {game}")
                if amount < 0: raise HTTPException(status_code=400, detail=f"Invalid fixed price for {game}")
                prices[player][str(duration)] = amount
        normalized[game] = {"enabled_modes": list(dict.fromkeys(modes)), "time_based": {"players": normalized_rows}, "fixed_duration": {"durations": durations, "prices": prices}}
    return normalized


async def _get_game_pricing():
    saved = await db.settings.find_one({"key": "game_pricing"}, {"_id": 0})
    value = (saved or {}).get("value") or {}

    # Defaults are only for a club that has never saved pricing. Once a pricing
    # document exists, its values are authoritative: zero/empty values stay
    # cleared and must never be repopulated from historical defaults.
    if not saved:
        result = dict(DEFAULT_GAME_PRICING)
        result["game_configs"] = _default_game_configs()
    else:
        result = {
            "snooker": value.get("snooker") or {"players": {}, "extra_minute": 0},
            "mini_snooker": value.get("mini_snooker") or {"players": {}, "extra_minute": 0},
            "pool": value.get("pool") or {"package_30": 0, "package_60": 0},
            "ps5": value.get("ps5") or {"package_30": {}, "package_60": {}},
            "rd_price": value.get("rd_price", 0),
        }
        raw_configs = value.get("game_configs")
        result["game_configs"] = _normalize_game_configs(raw_configs) if isinstance(raw_configs, dict) else {}

    result["duration_options"] = {
        game: list((config.get("fixed_duration") or {}).get("durations", []))
        for game, config in (result.get("game_configs") or {}).items()
    }
    # PS5 duration options are still the separate supported booking blocks.
    result["duration_options"].setdefault("ps5", list(GAME_DURATION_OPTIONS["ps5"]))
    return result


def _game_type(session_or_table):
    # Preserve unknown/separate game identifiers (including PS5) rather than
    # accidentally routing them through the regular-table timer billing.
    return (session_or_table or {}).get("game_type") or "snooker"


def _fixed_block_price(game_type: str, player_count: int, duration_minutes: int, pricing=None) -> float:
    pricing = pricing or DEFAULT_GAME_PRICING
    matrix = (pricing.get("game_configs") or {}).get(game_type) or {}
    fixed_matrix = matrix.get("fixed_duration") or {}
    matrix_price = ((fixed_matrix.get("prices") or {}).get(str(player_count)) or {}).get(str(int(duration_minutes)))
    if matrix_price is not None:
        return round(float(matrix_price), 2)
    if game_type == "pool":
        if duration_minutes == 30:
            return float(pricing["pool"]["package_30"])
        if duration_minutes == 60:
            return float(pricing["pool"]["package_60"])
        raise HTTPException(status_code=400, detail="Pool packages are 30 or 60 minutes")
    if game_type == "ps5":
        # PS5 uses fixed 30-minute and 60-minute blocks, never hourly proration.
        ps5 = pricing.get("ps5", {})
        package_30 = ps5.get("package_30", {})
        package_60 = ps5.get("package_60", {})
        minutes = int(duration_minutes)
        if minutes <= 0 or minutes % 30 != 0:
            raise HTTPException(status_code=400, detail="PS5 duration must use 30-minute increments")
        legacy_hourly = ps5.get("players", {})
        legacy_rate = legacy_hourly.get(str(player_count), legacy_hourly.get(player_count))
        rate_60 = package_60.get(str(player_count), package_60.get(player_count))
        rate_30 = package_30.get(str(player_count), package_30.get(player_count))
        # Existing live sessions retain their old hourly pricing snapshot.
        if rate_60 is None and legacy_rate is not None:
            rate_60 = float(legacy_rate)
        if rate_30 is None and legacy_rate is not None:
            rate_30 = round(float(legacy_rate) / 2, 2)
        if rate_30 is None or rate_60 is None:
            raise HTTPException(status_code=400, detail="Choose a valid player count")
        full_hours, remainder = divmod(minutes, 60)
        amount = full_hours * float(rate_60)
        if remainder:
            amount += float(rate_30)
        return round(amount, 2)
    rates = pricing.get(game_type, {}).get("players", {})
    base = rates.get(str(player_count), rates.get(player_count))
    if base is None:
        raise HTTPException(status_code=400, detail="Choose a valid player count")
    extra_rate = float(pricing.get(game_type, {}).get("extra_minute", 5))
    return float(base) + max(0, duration_minutes - 30) * extra_rate


def _dt_seconds_since(value, now):
    if not value:
        return 0.0
    try:
        start = datetime.fromisoformat(value)
        return max(0.0, (now - start).total_seconds())
    except (TypeError, ValueError):
        return 0.0


def _game_timer_played_seconds(session, now=None):
    now = now or now_utc()
    total = 0.0
    for segment in session.get("game_billing_segments", []):
        if segment.get("kind") == "fixed":
            played = float(segment.get("played_seconds", 0))
            if segment.get("started_at") and not session.get("is_paused"):
                played += _dt_seconds_since(segment.get("started_at"), now)
            total += played
        elif segment.get("kind") == "countup":
            total += float(segment.get("elapsed_seconds", 0))
            if segment.get("started_at") and not session.get("is_paused"):
                total += _dt_seconds_since(segment.get("started_at"), now)
    return max(0, int(total))


def _game_timer_amount(session, now=None):
    """Return the sum of every fixed block and every count-up segment."""
    now = now or now_utc()
    total = 0.0
    for seg in session.get("game_billing_segments", []) or []:
        if seg.get("kind") == "fixed":
            total += float(seg.get("amount", 0) or 0)
        elif seg.get("kind") == "countup":
            seconds = float(seg.get("elapsed_seconds", 0) or 0)
            if seg.get("started_at") and not session.get("is_paused"):
                seconds += _dt_seconds_since(seg.get("started_at"), now)
            total += ((int(seconds) + 59) // 60) * float(seg.get("rate_per_minute", 5) or 5)
    return round(total + float(session.get("rd_amount", 0) or 0), 2)


def _game_timer_segment_summary(session, now=None):
    """Stable, invoice-safe breakdown of all timer blocks in chronological order."""
    now = now or now_utc()
    rows = []
    total_seconds = 0
    total_amount = 0.0
    for index, seg in enumerate(session.get("game_billing_segments", []) or [], start=1):
        kind = seg.get("kind")
        if kind == "fixed":
            seconds = float(seg.get("played_seconds", 0) or 0)
            if seg.get("started_at") and not session.get("is_paused"):
                seconds += _dt_seconds_since(seg.get("started_at"), now)
            amount = float(seg.get("amount", 0) or 0)
            label = f"Timer block {index}"
        elif kind == "countup":
            seconds = float(seg.get("elapsed_seconds", 0) or 0)
            if seg.get("started_at") and not session.get("is_paused"):
                seconds += _dt_seconds_since(seg.get("started_at"), now)
            amount = ((int(seconds) + 59) // 60) * float(seg.get("rate_per_minute", 5) or 5)
            label = f"Extra time {index}"
        else:
            continue
        seconds = max(0, int(seconds))
        total_seconds += seconds
        total_amount += amount
        rows.append({
            "id": seg.get("id") or f"segment-{index}",
            "kind": kind,
            "label": label,
            "player_count": seg.get("player_count"),
            "duration_seconds": seconds,
            "duration_minutes": int(seconds // 60),
            "amount": round(amount, 2),
            "status": seg.get("status") or ("active" if seg.get("started_at") else "completed"),
        })
    return {
        "segments": rows,
        "duration_seconds": total_seconds,
        "duration_minutes": int(total_seconds // 60),
        "table_amount": round(total_amount + float(session.get("rd_amount", 0) or 0), 2),
    }


def _pause_game_timer(session, now):
    updates = {}
    segments = list(session.get("game_billing_segments", []))
    mode = session.get("timer_mode")
    if mode == "countdown" and session.get("timer_started_at"):
        elapsed = _dt_seconds_since(session.get("timer_started_at"), now)
        remaining = max(0, int(float(session.get("timer_remaining_seconds", 0)) - elapsed))
        if segments and segments[-1].get("kind") == "fixed" and segments[-1].get("started_at"):
            segments[-1]["played_seconds"] = float(segments[-1].get("played_seconds", 0)) + min(elapsed, float(session.get("timer_remaining_seconds", 0)))
            segments[-1]["started_at"] = None
        updates.update({"timer_remaining_seconds": remaining, "timer_started_at": None})
    elif mode == "countup" and segments and segments[-1].get("kind") == "countup" and segments[-1].get("started_at"):
        segments[-1]["elapsed_seconds"] = float(segments[-1].get("elapsed_seconds", 0)) + _dt_seconds_since(segments[-1]["started_at"], now)
        segments[-1]["started_at"] = None
        updates["timer_started_at"] = None
    if segments:
        updates["game_billing_segments"] = segments
    return updates


def _resume_game_timer(session, now):
    updates = {}
    segments = list(session.get("game_billing_segments", []))
    if session.get("timer_mode") == "countdown" and int(session.get("timer_remaining_seconds", 0)) > 0:
        updates["timer_started_at"] = iso(now)
        if segments and segments[-1].get("kind") == "fixed":
            segments[-1]["started_at"] = iso(now)
    elif session.get("timer_mode") == "countup" and segments and segments[-1].get("kind") == "countup":
        segments[-1]["started_at"] = iso(now)
        updates["timer_started_at"] = iso(now)
    if segments:
        updates["game_billing_segments"] = segments
    return updates


async def _sync_game_timer(session, now=None):
    """Persist countdown expiry so the server, not the browser, decides when play time ends."""
    if not session or not session.get("game_timer_enabled"):
        return session
    now = now or now_utc()
    if session.get("timer_mode") == "countdown" and not session.get("is_paused") and session.get("timer_started_at"):
        elapsed = _dt_seconds_since(session.get("timer_started_at"), now)
        remaining = max(0, int(float(session.get("timer_remaining_seconds", 0)) - elapsed))
        if remaining <= 0:
            segments = list(session.get("game_billing_segments", []))
            if segments and segments[-1].get("kind") == "fixed":
                seg = segments[-1]
                seg["played_seconds"] = float(seg.get("played_seconds", 0)) + float(session.get("timer_remaining_seconds", 0))
                seg["started_at"] = None
                seg["status"] = "completed"
            # Preserve the actual scheduled expiry timestamp. The sync loop may
            # notice expiry several seconds later; that polling delay must count
            # as elapsed play time when staff adds another fixed-duration block.
            timer_started_at = datetime.fromisoformat(session["timer_started_at"])
            if timer_started_at.tzinfo is None:
                timer_started_at = timer_started_at.replace(tzinfo=timezone.utc)
            scheduled_expiry = timer_started_at + timedelta(
                seconds=float(session.get("timer_remaining_seconds", 0) or 0)
            )
            updates = {
                "timer_mode": "awaiting_decision",
                "timer_remaining_seconds": 0,
                "timer_started_at": None,
                "timer_expired_at": iso(scheduled_expiry),
                # Reset the one-time notification marker for this timer block.
                # Without this, a later fixed block can expire silently after
                # an earlier block already sent its alert.
                "timer_expiry_alert_sent": False,
                "game_billing_segments": segments,
            }
            await db.sessions.update_one({"id": session["id"], "status": "active"}, {"$set": updates})
            session.update(updates)
        # Keep the persisted remaining value paired with the original timer_started_at.
        # The client and server both derive the live remainder from that same anchor.
    return session


def _time_based_rate(game_type, player_count, pricing=None):
    pricing = pricing or DEFAULT_GAME_PRICING
    row = (((pricing.get("game_configs") or {}).get(game_type) or {}).get("time_based") or {}).get("players", {}).get(str(player_count)) or {}
    if row:
        per_minute = float(row.get("per_minute", 0) or 0)
        per_hour = float(row.get("per_hour", 0) or 0)
        unit = row.get("billing_unit", "minute")
        return per_minute if unit == "minute" else per_hour / 60.0
    return float(pricing.get(game_type, {}).get("extra_minute", 5) or 0)


def _new_fixed_segment(game_type, player_count, duration_minutes, now, pricing=None, pricing_mode="fixed_duration"):
    pricing = pricing or DEFAULT_GAME_PRICING
    if pricing_mode == "time_based":
        rate_per_minute = _time_based_rate(game_type, player_count, pricing)
        amount = round(rate_per_minute * int(duration_minutes), 2)
    else:
        amount = _fixed_block_price(game_type, player_count, duration_minutes, pricing)
        rate_per_minute = _time_based_rate(game_type, player_count, pricing) if pricing_mode == "time_based" else float(pricing.get(game_type, {}).get("extra_minute", 5) or 0)
    return {
        "id": str(uuid.uuid4()),
        "kind": "fixed",
        "player_count": int(player_count),
        "duration_minutes": int(duration_minutes),
        "duration_seconds": int(duration_minutes) * 60,
        "played_seconds": 0,
        "amount": amount,
        "rate_per_minute": float(rate_per_minute),
        "started_at": iso(now),
        "status": "active",
    }

# ---- Models ----
class GamePricingUpdate(BaseModel):
    pricing: Dict

class LoginReq(BaseModel):
    email: EmailStr
    password: str

class ForgotPasswordReq(BaseModel):
    email: EmailStr


class ResetPasswordReq(BaseModel):
    token: str
    password: str

class TableIn(BaseModel):
    table_number: str
    table_name: str
    table_size: Literal["large", "small"] = "large"
    hourly_rate: float = 0
    status: str = "available"  # available | running | reserved | maintenance

class PS5StationIn(BaseModel):
    table_number: str
    table_name: str
    status: Literal["available", "maintenance"] = "available"

class PS5StationUpdate(BaseModel):
    table_number: Optional[str] = None
    table_name: Optional[str] = None
    status: Optional[Literal["available", "maintenance"]] = None

class PS5BookingCreate(BaseModel):
    customer_name: str
    phone: Optional[str] = ""
    table_id: Optional[str] = None
    start_at: str
    end_at: str
    player_count: int = Field(ge=1, le=4)
    membership_id: Optional[str] = None
    package_id: Optional[str] = None
    package_sale_id: Optional[str] = None
    notes: Optional[str] = ""

class TableUpdate(BaseModel):
    table_number: Optional[str] = None
    table_name: Optional[str] = None
    hourly_rate: Optional[float] = None
    status: Optional[str] = None
    table_size: Optional[Literal["large", "small"]] = None

class SnackIn(BaseModel):
    name: str
    category: str
    price: float
    stock_quantity: int = 0
    image_url: Optional[str] = None

class SnackUpdate(BaseModel):
    name: Optional[str] = None
    category: Optional[str] = None
    price: Optional[float] = None
    stock_quantity: Optional[int] = None
    image_url: Optional[str] = None

class CategoryIn(BaseModel):
    name: str

class SessionStart(BaseModel):
    table_id: str
    customer_name: str = ""
    phone: str = Field(default="", pattern=r"^(?:\d{10})?$")
    notes: Optional[str] = ""
    billing_type: Literal["normal", "membership", "package"] = "normal"
    pricing_mode: Literal["time_based", "fixed_duration"] = "time_based"
    membership_id: Optional[str] = None
    package_id: Optional[str] = None
    package_sale_id: Optional[str] = None
    booking_id: Optional[str] = None
    player_count: Optional[int] = Field(default=2, ge=1, le=20)
    rd_selected: bool = False
    duration_minutes: Optional[int] = Field(default=30, ge=1, le=1440)
    game_type: Optional[Literal["snooker", "mini_snooker", "pool", "ps5"]] = None
    pin_enabled: bool = False
    apply_happy_hour: bool = False
    happy_hour_rule_id: Optional[str] = None
    actual_start_time: Optional[str] = None

class TimerExtend(BaseModel):
    duration_minutes: int = Field(ge=1, le=1440)

class SessionPlayerCountUpdate(BaseModel):
    player_count: int = Field(ge=1, le=20)

class MembershipCreate(BaseModel):
    member_name: str
    phone: Optional[str] = ""
    plan: Literal["bronze", "silver", "gold", "platinum"]

class PackageIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: Optional[str] = ""
    price: float = Field(ge=0)
    games: List[str] = Field(default_factory=list)
    table_types: List[str] = Field(default_factory=list)
    player_limit: Optional[int] = Field(default=None, ge=1, le=20)
    duration_minutes: Optional[int] = Field(default=None, ge=1, le=10080)
    terms: Optional[str] = ""
    restrictions: Optional[str] = ""
    is_active: bool = True

class PackageSaleIn(BaseModel):
    package_id: str
    customer_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(default="", max_length=20)
    payment_method: Literal["cash", "upi", "card", "bank", "credit"] = "cash"
    amount_paid: float = Field(ge=0)
    notes: Optional[str] = ""

class MembershipPackageIn(BaseModel):
    name: str
    price: float = Field(ge=0)
    total_hours: int = Field(gt=0)
    daily_minutes: int = Field(default=120, gt=0)
    validity_days: int = Field(default=30, gt=0)
    description: Optional[str] = ""
    is_active: bool = True

class ManagedMemberIn(BaseModel):
    member_name: str
    phone: str
    package_id: str
    payment_method: Literal["cash", "upi", "card", "bank", "credit"] = "cash"

class ManagedMemberUpdate(BaseModel):
    member_name: Optional[str] = None
    phone: Optional[str] = None
    package_id: Optional[str] = None
    status: Optional[Literal["active", "inactive"]] = None

class SnackOrderItem(BaseModel):
    snack_id: str
    quantity: int

class FoodOrderCreate(BaseModel):
    customer_name: Optional[str] = ""
    items: List[SnackOrderItem]
    discount: float = 0
    payment_method: Optional[str] = None
    # Food Only sales are completed at checkout; table orders remain pending.
    status: Literal["pending", "completed"] = "pending"
    billing_type: Literal["normal", "credit"] = "normal"
    credit_customer_id: Optional[str] = None
    payment_received: float = Field(default=0, ge=0)
    credit_payment_method: Literal["cash", "upi", "card", "bank"] = "cash"
    idempotency_key: Optional[str] = Field(default=None, min_length=8, max_length=100)

class FoodOrderAttach(BaseModel):
    table_id: str
    customer_name: str = ""
    phone: str = Field(default="", pattern=r"^(?:\d{10})?$")
    # PS5 is a valid game type when starting a session from a food order.
    game_type: Optional[Literal["snooker", "mini_snooker", "pool", "ps5"]] = None
    # Membership billing is supported only for PS5 and is validated by start_session.
    billing_type: Literal["normal", "membership"] = "normal"
    pricing_mode: Literal["time_based", "fixed_duration"] = "time_based"
    membership_id: Optional[str] = None
    # PS5 supports 1-4 players; cue sports are validated by start_session.
    player_count: Optional[int] = Field(default=2, ge=1, le=20)
    rd_selected: bool = False
    duration_minutes: Optional[int] = Field(default=30, ge=1, le=1440)
    pin_enabled: bool = False
    apply_happy_hour: bool = False
    happy_hour_rule_id: Optional[str] = None

class TableQrPinVerify(BaseModel):
    pin: str = Field(min_length=4, max_length=4, pattern=r"^\d{4}$")

class PublicSnackOrderItem(BaseModel):
    snack_id: str
    quantity: int = Field(ge=1, le=50)

class PublicSnackOrder(BaseModel):
    items: List[PublicSnackOrderItem] = Field(min_length=1, max_length=30)

class FreezeSnapshot(BaseModel):
    end_time: str
    duration_seconds: Optional[int] = None
    duration_minutes: int
    table_amount: float
    snacks_amount: Optional[float] = None
    grand_total_exact: Optional[float] = None
    grand_total: Optional[int] = None

class SessionEnd(BaseModel):
    discount: float = 0.0
    tax_percent: float = 0.0
    payment_method: str = "cash"
    payment_notes: Optional[str] = ""
    payments: Optional[List[dict]] = None
    freeze_snapshot: Optional[FreezeSnapshot] = None
    automatic_end: bool = False


# ---- Expense Categories ----

DEFAULT_EXPENSE_CATEGORIES = [
    {
        "name": "Fixed Expenses",
        "subcategories": [
            "Rent",
            "Salary",
            "Electricity",
            "Water",
            "Internet",
            "Security",
            "Insurance",
            "Software",
        ],
    },
    {
        "name": "Equipment",
        "subcategories": [
            "Cloth",
            "Cushion",
            "Cue Repair",
            "Cue Tips",
            "Balls",
            "Chalk",
            "Pocket Repair",
            "Lighting",
        ],
    },
    {
        "name": "Food & Beverage Purchases",
        "subcategories": [
            "Snacks",
            "Beverages",
            "Kitchen Supplies",
        ],
    },
    {
        "name": "Operations",
        "subcategories": [
            "Cleaning",
            "Consumables",
            "Stationery",
        ],
    },
    {
        "name": "Marketing",
        "subcategories": [
            "Ads",
            "Print",
            "Digital",
            "Events",
        ],
    },
    {
        "name": "Maintenance",
        "subcategories": [
            "Table Service",
            "AC/HVAC",
            "Plumbing",
            "General",
        ],
    },
    {
        "name": "Taxes & Finance",
        "subcategories": [
            "GST",
            "Bank Fees",
            "Interest",
        ],
    },
    {
        "name": "Tournament Expenses",
        "subcategories": [
            "Prize Money",
            "Trophies",
            "Refreshments",
        ],
    },
    {
        "name": "Miscellaneous",
        "subcategories": [
            "Other",
        ],
    },
]

PAYMENT_METHODS = ["cash", "upi", "card", "bank", "credit"]

class ExpenseCategoryCreate(BaseModel):
    name: str


class ExpenseCategoryUpdate(BaseModel):
    name: str


class ExpenseSubcategoryCreate(BaseModel):
    name: str


class ExpenseSubcategoryUpdate(BaseModel):
    name: str

class ExpenseIn(BaseModel):
    date: str  # ISO date
    category: str
    subcategory: Optional[str] = ""
    amount: float
    payment_method: str = "cash"
    vendor_id: Optional[str] = None
    vendor_name: Optional[str] = ""
    notes: Optional[str] = ""
    bill_url: Optional[str] = ""
    recurring: bool = False
    recurring_frequency: Optional[str] = None  # monthly | weekly | yearly

class ExpenseUpdate(BaseModel):
    date: Optional[str] = None
    category: Optional[str] = None
    subcategory: Optional[str] = None
    amount: Optional[float] = None
    payment_method: Optional[str] = None
    vendor_id: Optional[str] = None
    vendor_name: Optional[str] = None
    notes: Optional[str] = None
    bill_url: Optional[str] = None

class VendorIn(BaseModel):
    name: str
    contact: Optional[str] = ""
    phone: Optional[str] = ""
    email: Optional[str] = ""
    address: Optional[str] = ""
    category: Optional[str] = ""
    notes: Optional[str] = ""

class RecurringIn(BaseModel):
    name: str
    category: str
    subcategory: Optional[str] = ""
    amount: float
    payment_method: str = "cash"
    vendor_id: Optional[str] = None
    vendor_name: Optional[str] = ""
    frequency: str = "monthly"  # monthly | weekly | yearly
    day_of_month: int = 1
    active: bool = True
    notes: Optional[str] = ""


# ---- Expense Category Migration ----

async def ensure_expense_categories():
    existing = await db.expense_categories.find(
        {},
        {"_id": 0}
    ).to_list(1000)

    now = iso(now_utc())

    # If categories already exist in the NEW structure,
    # don't recreate them.
    if existing and all(
        "id" in c and
        "name" in c and
        "subcategories" in c
        for c in existing
    ):
        print("Expense categories already migrated. Skipping migration.")
        return

    # Build categories from the default structure.
    category_map = {}

    for index, category in enumerate(
        DEFAULT_EXPENSE_CATEGORIES,
        start=1
    ):
        category_id = str(uuid.uuid4())

        subcategories = []

        for sub_name in category["subcategories"]:
            subcategories.append({
                "id": str(uuid.uuid4()),
                "name": sub_name,
                "active": True,
                "created_at": now,
            })

        category_map[category["name"].lower()] = {
            "id": category_id,
            "name": category["name"],
            "active": True,
            "sort_order": index,
            "subcategories": subcategories,
            "created_at": now,
            "updated_at": now,
        }

    # Convert any OLD category/subcategory records.
    for old in existing:
        old_category = (old.get("category") or "").strip()
        old_subcategory = (old.get("subcategory") or "").strip()

        if not old_category:
            continue

        category_key = old_category.lower()

        # Create custom category if it isn't one
        # of our default categories.
        if category_key not in category_map:
            category_map[category_key] = {
                "id": str(uuid.uuid4()),
                "name": old_category,
                "active": True,
                "sort_order": len(category_map) + 1,
                "subcategories": [],
                "created_at": now,
                "updated_at": now,
            }

        # Preserve old subcategory.
        if old_subcategory:
            existing_subcategories = {
                s["name"].lower()
                for s in category_map[category_key]["subcategories"]
            }

            if old_subcategory.lower() not in existing_subcategories:
                category_map[category_key]["subcategories"].append({
                    "id": str(uuid.uuid4()),
                    "name": old_subcategory,
                    "active": True,
                    "created_at": now,
                })

    categories = list(category_map.values())

    # Rebuild sort order.
    for index, category in enumerate(categories, start=1):
        category["sort_order"] = index

    # Replace old category documents with the
    # new category structure.
    await db.expense_categories.delete_many({})

    if categories:
        await db.expense_categories.insert_many(categories)

    print(
        f"Migrated {len(categories)} expense categories "
        f"to the new structure."
    )

USER_CACHE = {}
USER_CACHE_TTL = 30  # seconds

# ---- Auth dependency ----
async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security)
):
    if not credentials or not credentials.credentials:
        raise HTTPException(
            status_code=401,
            detail="Not authenticated"
        )

    token = credentials.credentials

    try:
        payload = jwt.decode(
            token,
            JWT_SECRET,
            algorithms=[JWT_ALG]
        )
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=401,
            detail="Token expired"
        )
    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=401,
            detail="Invalid token"
        )

    user_id = payload["sub"]
    now = time.monotonic()

    cached = USER_CACHE.get(user_id)

    if cached:
        user, cached_at = cached

        if now - cached_at < USER_CACHE_TTL:
            return user

        USER_CACHE.pop(user_id, None)

    user = await db.users.find_one(
        {"id": user_id},
        {"_id": 0, "password_hash": 0}
    )

    if not user:
        raise HTTPException(
            status_code=401,
            detail="User not found"
        )

    USER_CACHE[user_id] = (user, now)

    return user

def is_admin_role(user_or_role) -> bool:
    """Return True for the club's primary owner/admin roles, never for staff."""
    role = user_or_role.get("role") if isinstance(user_or_role, dict) else user_or_role
    return str(role or "").strip().lower() in {"admin", "owner"}


def require_admin(user=Depends(get_current_user)):
    if not is_admin_role(user):
        raise HTTPException(status_code=403, detail="Admin only")
    return user

@app.get("/api/diagnostics/mongodb-latency")
async def mongodb_latency(
    current_user=Depends(require_admin)):
    
    """Temporary diagnostic: measure MongoDB round-trip latency."""
    samples = []

    try:
        for _ in range(10):
            start = time.perf_counter()
            await db.command("ping")
            samples.append(round((time.perf_counter() - start) * 1000, 2))

        ordered = sorted(samples)

        return {
            "samples_ms": samples,
            "min_ms": min(samples),
            "max_ms": max(samples),
            "average_ms": round(sum(samples) / len(samples), 2),
            "p95_ms": ordered[min(len(ordered) - 1, 8)],
        }

    except Exception:
        logger.exception("MongoDB latency diagnostic failed")
        raise HTTPException(
            status_code=503,
            detail="MongoDB diagnostic failed. Check Railway logs."
        )


# Staff permissions: one module-level access switch plus focused action permissions.
# Existing manage_* permissions are migrated by normalize_permissions for compatibility.
DEFAULT_STAFF_PERMISSIONS = {
    # Module access (view-only access is enabled by default).
    "view_dashboard": True,
    "view_tables": True,
    "view_ps5": True,
    "view_memberships": True,
    "view_sessions": True,
    "view_snacks": True,
    "view_food_orders": True,
    "view_expenses": True,
    "view_reports": True,
    "view_settings": True,
    "view_credit": True,
    "view_packages": True,
    "view_bills": True,
    "view_staff": False,  # Staff management remains admin-only.

    # Tables
    "tables_create": False,
    "tables_edit": False,
    "tables_delete": False,
    "tables_recreate_qr": False,

    # PS5 bookings and stations
    "ps5_create_booking": False,
    "ps5_cancel_booking": False,
    "ps5_stations_create": False,
    "ps5_stations_edit": False,
    "ps5_stations_delete": False,

    # Packages
    "packages_manage": False,
    "packages_sell": False,

    # Bills
    "bills_revise": False,
    "bills_record_payment": False,

    # Memberships
    "memberships_create_member": False,
    "memberships_edit_member": False,
    "memberships_delete_member": False,
    "memberships_manage_packages": False,

    # Sessions
    "sessions_start": False,
    "sessions_pause": False,
    "sessions_resume": False,
    "sessions_extend": False,
    "sessions_end": False,
    "sessions_clear": False,
    "sessions_add_snacks": False,
    "sessions_remove_snacks": False,

    # Snacks and categories
    "snacks_create": False,
    "snacks_edit": False,
    "snacks_delete": False,
    "snacks_manage_categories": False,

    # Food orders
    "food_orders_create": False,
    "food_orders_complete": False,
    "food_orders_cancel": False,
    "food_orders_attach": False,
    "food_orders_start_table": False,

    # Expenses
    "expenses_create": False,
    "expenses_edit": False,
    "expenses_delete": False,
    "expenses_manage_setup": False,

    # Reports: separate financial visibility
    "view_revenue": True,
    "view_profit": True,

    # Settings
    "settings_update": False,

    # Credit management
    "credit_create_customer": False,
    "credit_edit_customer": False,
    "credit_delete_customer": False,
    "credit_record_payment": False,
}
ALL_PERMISSIONS = list(DEFAULT_STAFF_PERMISSIONS.keys())

PERMISSION_PARENT = {
    **{key: "view_tables" for key in ("tables_create", "tables_edit", "tables_delete", "tables_recreate_qr")},
    **{key: "view_ps5" for key in ("ps5_create_booking", "ps5_cancel_booking", "ps5_stations_create", "ps5_stations_edit", "ps5_stations_delete")},
    **{key: "view_memberships" for key in ("memberships_create_member", "memberships_edit_member", "memberships_delete_member", "memberships_manage_packages")},
    **{key: "view_packages" for key in ("packages_manage", "packages_sell")},
    **{key: "view_bills" for key in ("bills_revise", "bills_record_payment")},
    **{key: "view_sessions" for key in ("sessions_start", "sessions_pause", "sessions_resume", "sessions_extend", "sessions_end", "sessions_clear", "sessions_add_snacks", "sessions_remove_snacks")},
    **{key: "view_snacks" for key in ("snacks_create", "snacks_edit", "snacks_delete", "snacks_manage_categories")},
    **{key: "view_food_orders" for key in ("food_orders_create", "food_orders_complete", "food_orders_cancel", "food_orders_attach", "food_orders_start_table")},
    **{key: "view_expenses" for key in ("expenses_create", "expenses_edit", "expenses_delete", "expenses_manage_setup")},
    "view_revenue": "view_reports",
    "view_profit": "view_reports",
    "settings_update": "view_settings",
    **{key: "view_credit" for key in ("credit_create_customer", "credit_edit_customer", "credit_delete_customer", "credit_record_payment")},
}

# Old broad permissions are converted to their equivalent granular permissions.
# This preserves existing staff access until an admin chooses a more restricted setup.
LEGACY_MANAGE_TO_ACTIONS = {
    "manage_tables": ("tables_create", "tables_edit", "tables_delete"),
    "manage_ps5": ("ps5_create_booking", "ps5_cancel_booking", "ps5_stations_create", "ps5_stations_edit", "ps5_stations_delete"),
    "manage_memberships": ("memberships_create_member", "memberships_edit_member", "memberships_delete_member", "memberships_manage_packages"),
    "manage_sessions": ("sessions_start", "sessions_pause", "sessions_resume", "sessions_extend", "sessions_end", "sessions_add_snacks", "sessions_remove_snacks"),
    "manage_snacks": ("snacks_create", "snacks_edit", "snacks_delete", "snacks_manage_categories"),
    "manage_food_orders": ("food_orders_create", "food_orders_complete", "food_orders_cancel", "food_orders_attach", "food_orders_start_table"),
    "manage_expenses": ("expenses_create", "expenses_edit", "expenses_delete", "expenses_manage_setup"),
    "manage_settings": ("settings_update",),
}


def normalize_permissions(raw):
    raw = raw or {}
    normalized = {key: bool(raw.get(key, DEFAULT_STAFF_PERMISSIONS[key])) for key in ALL_PERMISSIONS}

    # One-time compatibility mapping for users who had the old broad manage toggles.
    for legacy_key, action_keys in LEGACY_MANAGE_TO_ACTIONS.items():
        if raw.get(legacy_key):
            for action_key in action_keys:
                if action_key not in raw:
                    normalized[action_key] = True
    if raw.get("clear_session") and "sessions_clear" not in raw:
        normalized["sessions_clear"] = True

    # An explicitly disabled parent always wins and blocks every child action.
    for child, parent in PERMISSION_PARENT.items():
        if parent in raw and not bool(raw.get(parent)):
            normalized[child] = False

    # If a child is enabled while the parent was not explicitly disabled,
    # ensure its module is available. The editor also applies this rule client-side.
    for child, parent in PERMISSION_PARENT.items():
        if normalized.get(child) and parent not in raw:
            normalized[parent] = True

    # Turning a module off disables every child permission, including financial views.
    for child, parent in PERMISSION_PARENT.items():
        if not normalized.get(parent, False):
            normalized[child] = False

    # Staff administration is intentionally restricted to administrators.
    normalized["view_staff"] = False
    return normalized


def has_permission(user: dict, perm: str) -> bool:
    if is_admin_role(user):
        return True
    if perm == "view_staff":
        return False
    permissions = normalize_permissions(user.get("permissions"))
    parent = PERMISSION_PARENT.get(perm)
    if parent and not permissions.get(parent, False):
        return False
    return bool(permissions.get(perm, False))


def require_permission(perm: str):
    def _dep(user=Depends(get_current_user)):
        if not has_permission(user, perm):
            raise HTTPException(status_code=403, detail=f"Permission denied: {perm}")
        return user
    return _dep

# ---- Game pricing settings (admin only) ----
@api.get("/settings/adjust-timing")
async def get_adjust_timing(user=Depends(require_permission("view_settings"))):
    saved = await db.settings.find_one({"key": "adjust_timing"}, {"_id": 0, "value": 1})
    value = (saved or {}).get("value") or {}
    games = value.get("games") if isinstance(value.get("games"), dict) else {}
    legacy_enabled = bool(value.get("enabled", False))
    return {"games": {game: bool(games.get(game, legacy_enabled)) for game in ("snooker", "mini_snooker", "pool", "ps5")}}


@api.put("/settings/adjust-timing")
async def update_adjust_timing(body: dict, user=Depends(require_permission("settings_update"))):
    games = body.get("games")
    if not isinstance(games, dict):
        raise HTTPException(status_code=400, detail="Game settings are required")
    normalized = {game: bool(games.get(game, False)) for game in ("snooker", "mini_snooker", "pool", "ps5")}
    value = {"games": normalized}
    await db.settings.update_one({"key": "adjust_timing"}, {"$set": {"key": "adjust_timing", "value": value, "updated_at": iso(now_utc()), "updated_by": user["id"]}}, upsert=True)
    return value


@api.get("/settings/game-pricing")
async def get_game_pricing(user=Depends(require_permission("view_settings"))):
    cached = await get_app_cache("settings", "game_pricing")
    if cached is not None:
        return cached
    pricing = await _get_game_pricing()
    await set_app_cache("settings", pricing, 30, "game_pricing")
    return pricing

@api.put("/settings/game-pricing")
async def update_game_pricing(body: GamePricingUpdate, user=Depends(require_permission("settings_update"))):
    p = body.pricing or {}
    try:
        for game in ("snooker", "mini_snooker"):
            players = p[game]["players"]
            if any(float(players[str(n)]) < 0 for n in range(2, 7)) or float(p[game]["extra_minute"]) < 0:
                raise ValueError()
        if any(float(p["pool"][k]) < 0 for k in ("package_30", "package_60")):
            raise ValueError()
        ps5_30 = p["ps5"]["package_30"]
        ps5_60 = p["ps5"]["package_60"]
        if any(float(ps5_30[str(n)]) < 0 or float(ps5_60[str(n)]) < 0 for n in range(1, 5)) or float(p["rd_price"]) < 0:
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid pricing values")

    normalized = {
        "snooker": {"players": {str(n): float(p["snooker"]["players"][str(n)]) for n in range(2, 7)}, "extra_minute": float(p["snooker"]["extra_minute"])},
        "mini_snooker": {"players": {str(n): float(p["mini_snooker"]["players"][str(n)]) for n in range(2, 7)}, "extra_minute": float(p["mini_snooker"]["extra_minute"])},
        "pool": {"package_30": float(p["pool"]["package_30"]), "package_60": float(p["pool"]["package_60"])},
        "ps5": {
            "package_30": {str(n): float(ps5_30[str(n)]) for n in range(1, 5)},
            "package_60": {str(n): float(ps5_60[str(n)]) for n in range(1, 5)},
        },
        "rd_price": float(p["rd_price"]),
        "game_configs": _normalize_game_configs(p.get("game_configs")),
    }
    await db.settings.update_one(
        {"key": "game_pricing"},
        {"$set": {"key": "game_pricing", "value": normalized, "updated_at": iso(now_utc()), "updated_by": user["id"]}},
        upsert=True,
    )
    # Read the document back so the API only reports success after persistence.
    await invalidate_app_cache("settings", "game_pricing")
    return await _get_game_pricing()


# ---- Timer extension game selection ----
TIMER_EXTENSION_GAMES = ("snooker", "mini_snooker", "pool", "ps5")

def _normalize_timer_extension_games(raw):
    if raw is None:
        return list(TIMER_EXTENSION_GAMES)
    if not isinstance(raw, list):
        raise HTTPException(status_code=400, detail="Timer extension games must be a list")
    games = list(dict.fromkeys(str(game).strip().lower() for game in raw))
    if any(game not in TIMER_EXTENSION_GAMES for game in games):
        raise HTTPException(status_code=400, detail="Select valid games for timer extension")
    return games

@api.get("/settings/timer-extension")
async def get_timer_extension_settings(user=Depends(require_permission("view_settings"))):
    cached = await get_app_cache("settings", "timer_extension_games")
    if cached is not None:
        return cached
    saved = await db.settings.find_one({"key": "timer_extension_games"}, {"_id": 0, "value": 1})
    result = {"games": _normalize_timer_extension_games((saved or {}).get("value"))}
    await set_app_cache("settings", result, 60, "timer_extension_games")
    return result

@api.put("/settings/timer-extension")
async def update_timer_extension_settings(body: dict, user=Depends(require_permission("settings_update"))):
    games = _normalize_timer_extension_games(body.get("games"))
    await db.settings.update_one(
        {"key": "timer_extension_games"},
        {"$set": {"key": "timer_extension_games", "value": games, "updated_at": iso(now_utc()), "updated_by": user["id"]}},
        upsert=True,
    )
    result = {"games": games}
    await invalidate_app_cache("settings", "timer_extension_games")
    return result


def _normalize_happy_hours(items):
    normalized = []
    for item in items or []:
        if not isinstance(item, dict):
            raise HTTPException(status_code=400, detail="Invalid Happy Hours rule")
        name = str(item.get("name") or "Happy Hours").strip()[:80]
        start_time, end_time = str(item.get("start_time") or ""), str(item.get("end_time") or "")
        try:
            days = sorted({int(day) for day in (item.get("days") or [])})
            percent = float(item.get("discount_percent", 0) or 0)
            flat_amount = float(item.get("discount_amount", 0) or 0)
            fixed_price = float(item.get("fixed_price", 0) or 0)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Invalid Happy Hours pricing or days")
        game_types = sorted({str(game) for game in (item.get("game_types") or ["snooker", "mini_snooker", "pool", "ps5"])})
        mode = str(item.get("pricing_mode") or "percentage").lower()
        time_pattern = r"([01]\d|2[0-3]):[0-5]\d"
        if not re.fullmatch(time_pattern, start_time) or not re.fullmatch(time_pattern, end_time) or start_time == end_time:
            raise HTTPException(status_code=400, detail="Enter valid, different 24-hour start and end times")
        if not days or any(day < 0 or day > 6 for day in days):
            raise HTTPException(status_code=400, detail="Select at least one day")
        if not game_types or any(game not in ("snooker", "mini_snooker", "pool", "ps5") for game in game_types):
            raise HTTPException(status_code=400, detail="Select valid game types")
        if mode not in ("percentage", "flat", "fixed_price"):
            raise HTTPException(status_code=400, detail="Select a valid Happy Hours pricing mode")
        if mode == "percentage" and not 0 < percent <= 100:
            raise HTTPException(status_code=400, detail="Percentage discount must be between 1 and 100")
        if mode == "flat" and flat_amount <= 0:
            raise HTTPException(status_code=400, detail="Flat discount must be greater than zero")
        if mode == "fixed_price" and fixed_price < 0:
            raise HTTPException(status_code=400, detail="Fixed promotional price cannot be negative")
        overrides = []
        seen_override_keys = set()
        duration_options = {game: set(options) for game, options in GAME_DURATION_OPTIONS.items()}
        for override in item.get("price_overrides") or []:
            if not isinstance(override, dict):
                raise HTTPException(status_code=400, detail="Invalid game/player promotional price")
            game = str(override.get("game_type") or "")
            try:
                players = int(override.get("player_count", 0))
                duration = int(override.get("duration_minutes", 0))
                price = float(override.get("price", -1))
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="Invalid game/player/duration promotional price")
            max_players = 20
            min_players = 1
            if (game not in game_types or not min_players <= players <= max_players
                    or not 1 <= duration <= 1440 or price < 0):
                raise HTTPException(status_code=400, detail="Invalid game/player/duration promotional price")
            key = (game, players, duration)
            if key in seen_override_keys:
                raise HTTPException(status_code=400, detail="Duplicate promotional price for the same game, player count and duration")
            seen_override_keys.add(key)
            overrides.append({"game_type": game, "player_count": players, "duration_minutes": duration, "price": price})
        if mode == "fixed_price" and "fixed_duration" in (item.get("billing_modes") or ["time_based", "fixed_duration"]) and not overrides:
            raise HTTPException(status_code=400, detail="Add at least one game, player count and duration promotional price")
        billing_modes = item.get("billing_modes", ["time_based", "fixed_duration"])
        if not isinstance(billing_modes, list) or not billing_modes or any(x not in ("time_based", "fixed_duration") for x in billing_modes):
            raise HTTPException(status_code=400, detail="Select at least one Happy Hours billing mode")
        time_based_overrides = []
        seen_time_keys = set()
        for rate in item.get("time_based_overrides") or []:
            if not isinstance(rate, dict):
                raise HTTPException(status_code=400, detail="Invalid time-based promotional rate")
            game = str(rate.get("game_type") or "")
            try:
                players = int(rate.get("player_count", 0)); per_minute = float(rate.get("per_minute", 0)); per_hour = float(rate.get("per_hour", 0)); unit = str(rate.get("billing_unit", "hour"))
            except (TypeError, ValueError):
                raise HTTPException(status_code=400, detail="Invalid time-based promotional rate")
            min_players, max_players = (1, 4) if game == "ps5" else (1, 20)
            if game not in game_types or not min_players <= players <= max_players or per_minute < 0 or per_hour < 0 or unit not in ("minute", "hour"):
                raise HTTPException(status_code=400, detail="Invalid time-based promotional rate")
            key = (game, players)
            if key in seen_time_keys:
                raise HTTPException(status_code=400, detail="Duplicate time-based promotional player rate")
            seen_time_keys.add(key)
            time_based_overrides.append({"game_type": game, "player_count": players, "per_minute": per_minute, "per_hour": per_hour, "billing_unit": unit})
        normalized.append({
            "id": str(item.get("id") or uuid.uuid4()), "name": name,
            "start_time": start_time, "end_time": end_time, "days": days,
            "game_types": game_types, "pricing_mode": mode,
            "discount_percent": percent if mode == "percentage" else 0,
            "discount_amount": flat_amount if mode == "flat" else 0,
            "fixed_price": fixed_price if mode == "fixed_price" else 0,
            "price_overrides": overrides,
            "billing_modes": list(dict.fromkeys(billing_modes)),
            "time_based_overrides": time_based_overrides,
            "active": bool(item.get("active", True)),
        })
    return normalized


@api.get("/settings/happy-hours")
async def get_happy_hours(user=Depends(require_permission("view_settings"))):
    cached = await get_app_cache("settings", "happy_hours")
    if cached is not None:
        return cached
    saved = await db.settings.find_one({"key": "happy_hours"}, {"_id": 0, "value": 1})
    result = {"rules": (saved or {}).get("value", [])}
    await set_app_cache("settings", result, 100, "happy_hours")
    return result


@api.put("/settings/happy-hours")
async def update_happy_hours(body: dict, user=Depends(require_permission("settings_update"))):
    rules = _normalize_happy_hours(body.get("rules") or [])
    await db.settings.update_one(
        {"key": "happy_hours"},
        {"$set": {"key": "happy_hours", "value": rules, "updated_at": iso(now_utc()), "updated_by": user["id"]}},
        upsert=True,
    )
    saved = await db.settings.find_one({"key": "happy_hours"}, {"_id": 0, "value": 1})
    result = {"rules": (saved or {}).get("value", [])}
    await invalidate_app_cache("settings", "happy_hours")
    return result


async def _active_happy_hour(game_type: str, started_at: datetime, duration_minutes: int = None, player_count: int = None, pricing_mode: str = None):
    saved = await db.settings.find_one({"key": "happy_hours"}, {"_id": 0, "value": 1})
    local = started_at.astimezone(CLUB_TIMEZONE)
    weekday, minute = local.weekday(), local.hour * 60 + local.minute
    for rule in (saved or {}).get("value", []):
        if not rule.get("active", True) or game_type not in (rule.get("game_types") or []):
            continue
        if pricing_mode and pricing_mode not in (rule.get("billing_modes") or ["time_based", "fixed_duration"]):
            continue
        start = int(rule["start_time"][:2]) * 60 + int(rule["start_time"][3:])
        end = int(rule["end_time"][:2]) * 60 + int(rule["end_time"][3:])
        if start < end:
            matches = start <= minute < end
            rule_weekday = weekday
        else:
            matches = minute >= start or minute < end
            rule_weekday = (weekday - 1) % 7 if minute < end else weekday
        if matches and rule_weekday in (rule.get("days") or []):
            # Fixed-price promotions are duration/player-specific. A rule must
            # have an exact override for the selected session or it is not eligible.
            selected_mode = pricing_mode or "fixed_duration"
            if rule.get("pricing_mode") == "fixed_price":
                if selected_mode == "fixed_duration":
                    overrides = rule.get("price_overrides") or []
                    exact_override = any(
                        str(item.get("game_type")) == game_type
                        and int(item.get("player_count") or 0) == int(player_count or 0)
                        and int(item.get("duration_minutes") or 0) == int(duration_minutes or 0)
                        for item in overrides
                    )
                else:
                    overrides = rule.get("time_based_overrides") or []
                    exact_override = any(
                        str(item.get("game_type")) == game_type
                        and int(item.get("player_count") or 0) == int(player_count or 0)
                        and (
                            float(item.get("per_minute", 0) or 0) > 0
                            if item.get("billing_unit") == "minute"
                            else float(item.get("per_hour", 0) or 0) > 0
                        )
                        for item in overrides
                    )
                if not exact_override:
                    continue
            return {
                "id": rule.get("id"), "name": rule.get("name") or "Happy Hours",
                "pricing_mode": rule.get("pricing_mode", "percentage"),
                "discount_percent": float(rule.get("discount_percent", 0) or 0),
                "discount_amount": float(rule.get("discount_amount", 0) or 0),
                "fixed_price": float(rule.get("fixed_price", 0) or 0),
                "price_overrides": list(rule.get("price_overrides") or []),
                "billing_modes": list(rule.get("billing_modes") or ["time_based", "fixed_duration"]),
                "time_based_overrides": list(rule.get("time_based_overrides") or []),
                "applied_at": iso(started_at),
            }
    return None


@api.get("/sessions/happy-hour-preview")
async def preview_session_happy_hour(
    game_type: Literal["snooker", "mini_snooker", "pool", "ps5"],
    duration_minutes: int = Query(30, ge=1, le=1440),
    player_count: int = Query(2, ge=1, le=20),
    pricing_mode: Literal["time_based", "fixed_duration"] = Query("time_based"),
    user=Depends(require_permission("sessions_start")),
):
    """Return a matching active promotion for the current club-local start time."""
    started_at = now_utc()
    rule = await _active_happy_hour(
        game_type, started_at, duration_minutes, player_count, pricing_mode
    )
    return {
        "eligible": bool(rule),
        "game_type": game_type,
        "checked_at": iso(started_at),
        "club_time": started_at.astimezone(CLUB_TIMEZONE).strftime("%I:%M %p").lstrip("0"),
        "rule": rule,
    }


def _happy_hour_table_adjustment(session, table_amount: float, rd_amount: float = 0.0):
    """Apply the promotion captured at session start to the complete session charge."""
    rule = session.get("happy_hour") or {}
    mode = rule.get("pricing_mode", "percentage")
    discountable = max(0.0, float(table_amount) - (float(rd_amount) if session.get("game_timer_enabled") else 0.0))
    discount = 0.0
    session_pricing_mode = session.get("pricing_mode", "fixed_duration")
    if session_pricing_mode == "time_based":
        player_count = int(session.get("player_count") or 0)
        rate = next((x for x in (rule.get("time_based_overrides") or [])
                     if x.get("game_type") == session.get("game_type")
                     and int(x.get("player_count") or 0) == player_count), None)
        if rate is not None:
            segments = session.get("game_billing_segments") or []
            # The first segment is the original pricing mode. A fixed block may
            # have been added later after an initially count-up session expired.
            segment = segments[0] if segments else None
            if segment is not None and segment.get("kind") != "fixed":
                segment = None
            promo_per_minute = float(rate.get("per_minute", 0) or 0) if rate.get("billing_unit") == "minute" else float(rate.get("per_hour", 0) or 0) / 60.0
            if segment is not None:
                duration = int(segment.get("duration_minutes") or session.get("duration_minutes") or 0)
                promo_price = round(promo_per_minute * duration, 2)
                initial_amount = float(segment.get("amount", 0) or 0)
            else:
                # Continue Normally starts with a count-up segment rather than
                # a prepaid fixed block. Apply the captured promotional rate to
                # that initial count-up segment only.
                segment = next((seg for seg in segments if seg.get("kind") == "countup"), None)
                if segment is None:
                    return 0.0
                seconds = float(segment.get("elapsed_seconds", 0) or 0)
                if segment.get("started_at") and not session.get("is_paused"):
                    seconds += _dt_seconds_since(segment.get("started_at"), now_utc())
                billed_minutes = (int(seconds) + 59) // 60
                initial_amount = billed_minutes * float(segment.get("rate_per_minute", 0) or 0)
                promo_price = billed_minutes * promo_per_minute
            discount = min(initial_amount, max(0.0, initial_amount - promo_price))
            return min(discountable, round(discount, 2))
    if mode == "percentage":
        discount = round(discountable * float(rule.get("discount_percent", 0) or 0) / 100.0, 2)
    elif mode == "flat":
        discount = round(min(discountable, float(rule.get("discount_amount", 0) or 0)), 2)
    elif mode == "fixed_price":
        player_count = int(session.get("player_count") or 0)
        initial_segment = next((seg for seg in (session.get("game_billing_segments") or [])
                                if seg.get("kind") == "fixed"), None)
        initial_duration = int((initial_segment or {}).get("duration_minutes") or session.get("duration_minutes") or 0)
        override = next((x for x in (rule.get("price_overrides") or [])
                         if x.get("game_type") == session.get("game_type")
                         and int(x.get("player_count") or 0) == player_count
                         and int(x.get("duration_minutes") or 0) == initial_duration), None)
        # Never silently turn an unmatched fixed-price promotion into a free session.
        if override is not None:
            initial_amount = float((initial_segment or {}).get("amount", discountable) or 0)
            promo_price = float(override.get("price", 0) or 0)
            discount = min(initial_amount, max(0.0, initial_amount - promo_price))
    return min(discountable, discount)


LOGIN_ATTEMPTS = defaultdict(deque)

LOGIN_MAX_ATTEMPTS = 5
LOGIN_WINDOW_SECONDS = 15 * 60


def check_login_rate_limit(ip: str):
    now = time.monotonic()
    attempts = LOGIN_ATTEMPTS[ip]

    while attempts and now - attempts[0] > LOGIN_WINDOW_SECONDS:
        attempts.popleft()

    if len(attempts) >= LOGIN_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=429,
            detail="Too many login attempts. Try again in 15 minutes."
        )


def record_failed_login(ip: str):
    LOGIN_ATTEMPTS[ip].append(time.monotonic())


def clear_login_attempts(ip: str):
    LOGIN_ATTEMPTS.pop(ip, None)

# ---- Auth Routes ----
@api.post("/auth/login")
async def login(req: LoginReq, request: Request):
    ip = request.client.host if request.client else "unknown"

    check_login_rate_limit(ip)

    email = req.email.lower()
    user = await db.users.find_one({"email": email})

    if not user or not verify_password(
        req.password,
        user["password_hash"]
    ):
        record_failed_login(ip)
        raise HTTPException(
            status_code=401,
            detail="Invalid email or password"
        )

    clear_login_attempts(ip)

    token = create_token(
        user["id"],
        user["email"],
        user["role"]
    )

    return {
        "access_token": token,
        "user": {
            "id": user["id"],
            "email": user["email"],
            "name": user["name"],
            "role": user["role"],
            "permissions": (
                {p: True for p in ALL_PERMISSIONS}
                if is_admin_role(user)
                else normalize_permissions(user.get("permissions"))
            ),
        },
    }


# ---- Password reset helpers ----
PASSWORD_RESET_WINDOW_SECONDS = 15 * 60
PASSWORD_RESET_MAX_PER_IP = 5
PASSWORD_RESET_MAX_PER_EMAIL = 3
PASSWORD_RESET_ATTEMPTS = defaultdict(deque)


def _password_reset_rate_key(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def check_password_reset_rate_limit(ip: str, email: str):
    now = time.monotonic()
    keys = (f"ip:{ip}", f"email:{_password_reset_rate_key(email)}")
    limits = (PASSWORD_RESET_MAX_PER_IP, PASSWORD_RESET_MAX_PER_EMAIL)

    for key, limit in zip(keys, limits):
        attempts = PASSWORD_RESET_ATTEMPTS[key]
        while attempts and now - attempts[0] > PASSWORD_RESET_WINDOW_SECONDS:
            attempts.popleft()
        if len(attempts) >= limit:
            raise HTTPException(
                status_code=429,
                detail="Too many password reset requests. Please try again later."
            )

    for key in keys:
        PASSWORD_RESET_ATTEMPTS[key].append(now)


async def send_password_reset_email(to_email: str, reset_link: str):
    api_key = os.getenv("MAILJET_API_KEY")
    secret_key = os.getenv("MAILJET_SECRET_KEY")
    sender_email = os.getenv("MAILJET_SENDER_EMAIL")
    if not api_key or not secret_key or not sender_email:
        raise RuntimeError("Mailjet configuration is incomplete")

    payload = {
        "Messages": [{
            "From": {"Email": sender_email, "Name": CLUB_NAME},
            "To": [{"Email": to_email}],
            "Subject": "Reset your Sadda Adda Snooker password",
            "TextPart": (
                "We received a request to reset your password. "
                f"Use this link within 30 minutes: {reset_link} "
                "If you did not request this, you can ignore this email."
            ),
            "HTMLPart": (
                '<div style="font-family:Arial,sans-serif;max-width:560px;'
                'margin:0 auto;color:#222;line-height:1.6">'
                f'<h2 style="color:#15803d">{CLUB_NAME}</h2>'
                '<h3>Password reset request</h3>'
                '<p>We received a request to reset your account password.</p>'
                f'<p><a href="{reset_link}" style="display:inline-block;'
                'padding:12px 20px;background:#15803d;color:#fff;'
                'text-decoration:none;border-radius:7px;font-weight:bold">'
                'Reset password</a></p>'
                '<p>This link expires in 30 minutes and can only be used once.</p>'
                '<p>If you did not request this, ignore this email.</p>'
                '</div>'
            )
        }]
    }

    def _send():
        response = requests.post(
            "https://api.mailjet.com/v3.1/send",
            auth=(api_key, secret_key),
            json=payload,
            timeout=20,
        )
        response.raise_for_status()
        result = response.json()
        messages = result.get("Messages") or []
        if not messages or messages[0].get("Status") != "success":
            raise RuntimeError("Mailjet did not accept the password reset email")
        return result

    return await asyncio.to_thread(_send)


@api.post("/auth/forgot-password")
async def forgot_password(req: ForgotPasswordReq, request: Request):
    email = str(req.email).strip().lower()
    ip = request.client.host if request.client else "unknown"
    check_password_reset_rate_limit(ip, email)

    generic_response = {
        "message": "If an account exists with this email, a password reset link will be sent."
    }

    user = await db.users.find_one({"email": email}, {"_id": 0, "id": 1, "email": 1})
    if not user:
        return generic_response

    frontend_url = (os.getenv("FRONTEND_URL") or "").strip().rstrip("/")
    if not frontend_url or not frontend_url.startswith("https://"):
        logger.error("Password reset unavailable: FRONTEND_URL must be a valid HTTPS URL")
        return generic_response

    raw_token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    created_at = now_utc()
    expires_at = created_at + timedelta(minutes=30)

    # One active reset token per account. Replacing this document invalidates
    # any previously issued link for the same account.
    await db.password_reset_tokens.replace_one(
        {"_id": user["id"]},
        {
            "_id": user["id"],
            "user_id": user["id"],
            "token_hash": token_hash,
            "created_at": created_at,
            "expires_at": expires_at,
            "used": False,
        },
        upsert=True,
    )

    reset_link = f"{frontend_url}/reset-password?token={raw_token}"
    try:
        await send_password_reset_email(email, reset_link)
    except Exception:
        logger.exception("Mailjet password reset email failed")

    return generic_response


@api.post("/auth/reset-password")
async def reset_password(req: ResetPasswordReq):
    validate_password_strength(req.password)

    if not req.token or len(req.token) > 500:
        raise HTTPException(status_code=400, detail="Reset link is invalid or expired.")

    token_hash = hashlib.sha256(req.token.encode("utf-8")).hexdigest()
    current_time = now_utc()

    # Atomically consume the token. A second request with the same token fails.
    reset_record = await db.password_reset_tokens.find_one_and_update(
        {
            "token_hash": token_hash,
            "used": False,
            "expires_at": {"$gt": current_time},
        },
        {"$set": {"used": True, "used_at": current_time}},
        return_document=ReturnDocument.BEFORE,
    )

    if not reset_record:
        raise HTTPException(
            status_code=400,
            detail="Reset link is invalid, expired, or already used.",
        )

    result = await db.users.update_one(
        {"id": reset_record["user_id"]},
        {"$set": {"password_hash": hash_password(req.password)}},
    )

    if result.matched_count == 0:
        await db.password_reset_tokens.delete_one({"_id": reset_record["_id"]})
        raise HTTPException(status_code=400, detail="Unable to reset password.")

    await db.password_reset_tokens.delete_one({"_id": reset_record["_id"]})
    USER_CACHE.pop(reset_record["user_id"], None)

    return {"message": "Password updated successfully."}


@api.get("/auth/me")
async def me(user=Depends(get_current_user)):
    if is_admin_role(user):
        user["permissions"] = {p: True for p in ALL_PERMISSIONS}
    else:
        user["permissions"] = normalize_permissions(user.get("permissions"))
    return user

@api.post("/auth/logout")
async def logout(user=Depends(get_current_user)):
    return {"ok": True}

# ---- Users (admin) ----
@api.get("/users")
async def list_users(user=Depends(require_admin)):
    users = await db.users.find({}, {"_id": 0, "password_hash": 0}).to_list(1000)
    for target in users:
        if is_admin_role(target):
            target["permissions"] = {key: True for key in ALL_PERMISSIONS}
        else:
            target["permissions"] = normalize_permissions(target.get("permissions"))
    return users

class UserIn(BaseModel):
    name: str
    email: EmailStr
    password: str
    role: str = "staff"
    permissions: Optional[dict] = None

class PermissionsUpdate(BaseModel):
    permissions: dict

class PasswordResetAdmin(BaseModel):
    password: str

class UserNameUpdate(BaseModel):
    name: str

@api.put("/users/{user_id}/password")
async def admin_reset_password(user_id: str, body: PasswordResetAdmin, user=Depends(require_admin)):
    target = await db.users.find_one({"id": user_id})
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    validate_password_strength(body.password)
    await db.users.update_one({"id": user_id}, {"$set": {"password_hash": hash_password(body.password)}})
    return {"ok": True, "message": f"Password reset for {target['email']}"}

@api.put("/users/{user_id}/name")
async def update_user_name(user_id: str, body: UserNameUpdate, user=Depends(require_admin)):
    name = " ".join((body.name or "").strip().split())
    if not name:
        raise HTTPException(status_code=400, detail="Name is required")
    if len(name) > 60:
        raise HTTPException(status_code=400, detail="Name must be 60 characters or fewer")

    target = await db.users.find_one({"id": user_id}, {"_id": 0, "password_hash": 0})
    if not target:
        raise HTTPException(status_code=404, detail="User not found")

    await db.users.update_one({"id": user_id}, {"$set": {"name": name, "updated_at": iso(now_utc())}})
    USER_CACHE.pop(user_id, None)
    target["name"] = name
    target["updated_at"] = iso(now_utc())
    return target


@api.post("/users")
async def create_user(body: UserIn, user=Depends(require_admin)):
    validate_password_strength(body.password)
    email = body.email.lower()
    if await db.users.find_one({"email": email}):
        raise HTTPException(status_code=400, detail="Email already exists")
    perms = body.permissions if body.permissions is not None else DEFAULT_STAFF_PERMISSIONS.copy()
    # normalize keys
    perms = normalize_permissions(perms)
    new_user = {
        "id": str(uuid.uuid4()),
        "name": body.name,
        "email": email,
        "password_hash": hash_password(body.password),
        "role": body.role,
        "permissions": perms,
        "created_at": iso(now_utc()),
    }
    await db.users.insert_one(new_user.copy())
    return {k: v for k, v in new_user.items() if k != "password_hash"}

@api.put("/users/{user_id}/permissions")
async def update_permissions(user_id: str, body: PermissionsUpdate, user=Depends(require_admin)):
    target = await db.users.find_one({"id": user_id}, {"_id": 0})
    if not target:
        raise HTTPException(status_code=404, detail="User not found")
    perms = normalize_permissions(body.permissions)
    print("=" * 50)
    print("UPDATING USER:", user_id)
    print("NEW PERMISSIONS:", perms)
    print("=" * 50)
    await db.users.update_one({"id": user_id}, {"$set": {"permissions": perms}})
    USER_CACHE.pop(user_id, None)
    target["permissions"] = perms
    target.pop("password_hash", None)
    return target

@api.get("/permissions/available")
async def available_permissions(user=Depends(require_admin)):
    return {"permissions": ALL_PERMISSIONS, "defaults": DEFAULT_STAFF_PERMISSIONS}

@api.delete("/users/{user_id}")
async def delete_user(user_id: str, user=Depends(require_admin)):
    if user_id == user["id"]:
        raise HTTPException(status_code=400, detail="Cannot delete self")
    res = await db.users.delete_one({"id": user_id})
    return {"deleted": res.deleted_count}

# ---- Tables ----
# ---- PS5 Advance Bookings ----
def _ps5_parse_datetime(value: str) -> datetime:
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CLUB_TIMEZONE)
        return dt.astimezone(timezone.utc)
    except (TypeError, ValueError, AttributeError):
        raise HTTPException(status_code=400, detail="Invalid booking date or time")


async def _ps5_active_session_blocks_booking(table_id: str, booking_start: datetime) -> bool:
    """Return whether an active PS5 session still occupies the station at booking_start.

    Timed sessions release the station at their exact countdown expiry.
    Paused, membership, and untimed sessions remain blocking because their end
    time cannot be predicted safely.
    """
    active_session = await db.sessions.find_one(
        {"table_id": table_id, "status": "active", "game_type": "ps5"},
        {"_id": 0}
    )
    if not active_session:
        return False

    # Membership sessions have no fixed game timer. Settle their credit ledger
    # first, then release the station when today's usable credit is exhausted.
    if active_session.get("billing_type") == "membership":
        if active_session.get("is_paused"):
            if active_session.get("membership_exhausted") and active_session.get("pause_started_at"):
                pause_at = _ps5_parse_datetime(active_session["pause_started_at"])
                return booking_start < pause_at
            return True

        active_session = await _settle_membership_usage(active_session, now_utc())
        if active_session.get("membership_exhausted") and active_session.get("pause_started_at"):
            pause_at = _ps5_parse_datetime(active_session["pause_started_at"])
            return booking_start < pause_at

        membership = await db.memberships.find_one(
            {"id": active_session.get("membership_id")},
            {"_id": 0}
        )
        if not membership:
            return True

        now = now_utc()
        state = await _membership_status(membership, at=now)
        if state.get("is_expired"):
            expected_end = _ps5_parse_datetime(membership["expires_at"])
        else:
            credit_seconds = min(
                max(0, int(state.get("remaining_seconds_today") or 0)),
                max(0, int(state.get("remaining_total_seconds") or 0)),
            )
            expected_end = now + timedelta(seconds=credit_seconds)
            expiry = _ps5_parse_datetime(membership["expires_at"])
            if expiry < expected_end:
                expected_end = expiry
        return booking_start < expected_end

    if not active_session.get("game_timer_enabled"):
        return True

    timer_mode = active_session.get("timer_mode")
    if timer_mode == "awaiting_decision":
        expired_at = active_session.get("timer_expired_at")
        if not expired_at:
            timer_started_at = active_session.get("timer_started_at")
            remaining = int(active_session.get("timer_remaining_seconds") or 0)
            if not timer_started_at:
                return True
            expected_end = _ps5_parse_datetime(timer_started_at) + timedelta(seconds=remaining)
        else:
            expected_end = _ps5_parse_datetime(expired_at)
    elif timer_mode == "countdown":
        if active_session.get("is_paused") or not active_session.get("timer_started_at"):
            return True
        timer_started_at = _ps5_parse_datetime(active_session["timer_started_at"])
        remaining = max(0, int(active_session.get("timer_remaining_seconds") or 0))
        expected_end = timer_started_at + timedelta(seconds=remaining)
    else:
        # Do not assume a release time for count-up or unknown timer modes.
        return True

    return booking_start < expected_end


async def _ps5_station_is_available(table_id: str, start: datetime, end: datetime):
    if await _ps5_active_session_blocks_booking(table_id, start):
        return False

    # Booking timestamps are stored through iso() after parsing to UTC, so
    # their ISO strings are consistently sortable for MongoDB range queries.
    overlap = await db.ps5_bookings.find_one(
        {
            "table_id": table_id,
            "status": "confirmed",
            "start_at": {"$lt": iso(end)},
            "end_at": {"$gt": iso(start)},
        },
        {"_id": 1},
    )
    return overlap is None


async def _ps5_mark_no_shows(now=None):
    """Expire unstarted reservations 15 minutes after their scheduled start."""
    now = now or now_utc()
    cutoff = iso(now - timedelta(minutes=15))
    overdue = await db.ps5_bookings.find(
        {"status": "confirmed", "start_at": {"$lte": cutoff}},
        {"_id": 0, "id": 1}
    ).to_list(5000)

    overdue_ids = [booking["id"] for booking in overdue if booking.get("id")]
    if not overdue_ids:
        return

    # Fetch all bookings that already have an active linked session in one
    # query, instead of issuing one find_one request per overdue reservation.
    started_bookings = await db.sessions.distinct(
        "ps5_booking_id",
        {
            "status": "active",
            "ps5_booking_id": {"$in": overdue_ids},
        },
    )
    started_ids = [booking_id for booking_id in started_bookings if booking_id]
    no_show_filter = {
        "status": "confirmed",
        "id": {"$in": overdue_ids},
    }
    if started_ids:
        no_show_filter["id"]["$nin"] = started_ids

    # Keep the status guard so a booking changed concurrently is not
    # overwritten. One update replaces up to 5,000 individual updates.
    await db.ps5_bookings.update_many(
        no_show_filter,
        {"$set": {"status": "no_show", "no_show_at": iso(now)}},
    )


@api.get("/ps5-bookings")
async def list_ps5_bookings(user=Depends(require_permission("view_ps5"))):
    now = now_utc()
    await _ps5_mark_no_shows(now)
    rows = await db.ps5_bookings.find(
        {
            "status": {"$in": ["confirmed", "no_show", "started", "completed"]},
            "end_at": {"$gte": iso(now - timedelta(days=1))},
        },
        {"_id": 0}
    ).sort("start_at", 1).to_list(5000)
    return rows


@api.post("/ps5-bookings")
async def create_ps5_booking(body: PS5BookingCreate, user=Depends(require_permission("ps5_create_booking"))):
    customer_name = body.customer_name.strip()
    if not customer_name:
        raise HTTPException(status_code=400, detail="Customer name is required")

    start = _ps5_parse_datetime(body.start_at)
    end = _ps5_parse_datetime(body.end_at)
    duration_seconds = (end - start).total_seconds()
    if body.membership_id and body.package_id:
        raise HTTPException(status_code=400, detail="A booking cannot use both a membership and a package")
    if body.membership_id:
        if duration_seconds <= 0 or duration_seconds > 7200 or duration_seconds % 60 != 0:
            raise HTTPException(status_code=400, detail="Membership PS5 bookings must be between 1 and 120 minutes")
    elif duration_seconds <= 0 or duration_seconds % 60 != 0:
        raise HTTPException(status_code=400, detail="Regular PS5 booking duration must be a positive whole number of minutes")
    if start < now_utc():
        raise HTTPException(status_code=400, detail="Cannot create a booking in the past")

    stations = await db.tables.find(
        {"game_type": "ps5"}, {"_id": 0}
    ).sort("table_number", 1).to_list(length=None)
    if not stations:
        raise HTTPException(status_code=400, detail="No PS5 stations configured")

    pricing = await _get_game_pricing()
    if not 1 <= int(body.player_count) <= 4:
        raise HTTPException(status_code=400, detail="PS5 supports 1 to 4 players")
    if not body.membership_id and not body.package_id:
        configured_durations = set(int(value) for value in (pricing.get("duration_options", {}).get("ps5") or []))
        selected_minutes = int(duration_seconds // 60)
        if selected_minutes not in configured_durations:
            raise HTTPException(status_code=400, detail="Choose a configured PS5 booking duration")
        configured_players = (pricing.get("game_configs", {}).get("ps5", {}).get("fixed_duration", {}).get("prices", {}) or {})
        if str(body.player_count) not in configured_players:
            raise HTTPException(status_code=400, detail="Choose a configured PS5 player count")
        if str(selected_minutes) not in (configured_players.get(str(body.player_count)) or {}):
            raise HTTPException(status_code=400, detail="No price is configured for this PS5 player count and duration")

    # Keep the legacy hourly_rate booking field populated from the configured
    # 60-minute PS5 package rate. Actual booking charges use fixed 30-minute blocks.
    hourly_rate = float(pricing["ps5"]["package_60"][str(body.player_count)])

    selected_package = None
    if body.package_id:
        selected_package = await db.packages.find_one({"id": body.package_id, "is_active": True}, {"_id": 0})
        if not selected_package:
            raise HTTPException(status_code=404, detail="Active package not found")
        allowed_games = selected_package.get("games") or []
        if allowed_games and "ps5" not in allowed_games:
            raise HTTPException(status_code=400, detail="This package cannot be used for PS5 bookings")
        if selected_package.get("player_limit"):
            body.player_count = int(selected_package["player_limit"])
        if selected_package.get("duration_minutes"):
            duration_seconds = int(selected_package["duration_minutes"]) * 60
            end = start + timedelta(seconds=duration_seconds)
        if not 1 <= int(body.player_count) <= 4:
            raise HTTPException(status_code=400, detail="PS5 supports 1 to 4 players")
        if not selected_package.get("duration_minutes"):
            raise HTTPException(status_code=400, detail="This package needs an included duration before it can be booked")
    elif body.package_sale_id:
        raise HTTPException(status_code=400, detail="Customer package sales are no longer used. Select a package from the catalogue.")

    membership = None
    if body.membership_id:
        membership = await db.memberships.find_one(
            {"id": body.membership_id, "status": "active"}, {"_id": 0}
        )
        if not membership:
            raise HTTPException(status_code=404, detail="Active membership not found")
        state = await _membership_status(membership, at=start)
        if state["is_expired"]:
            raise HTTPException(status_code=400, detail="Membership will be expired at the booking time")
        if state["remaining_total_seconds"] <= 0:
            raise HTTPException(status_code=400, detail="Membership has no remaining hours")

        # Reserve the daily membership allowance at booking time. Actual usage is
        # still deducted only when the session starts; confirmed future bookings
        # reserve capacity so multiple bookings cannot exceed the daily limit.
        daily_allowance_seconds = min(int(membership.get("daily_minutes", 120)), 120) * 60
        daily_usage = membership.get("daily_usage") or {}
        # Only reservations that overlap this requested booking can consume
        # any of its daily allowance. All stored booking times are UTC ISO strings.
        existing_reservations = await db.ps5_bookings.find(
            {
                "membership_id": membership["id"],
                "status": "confirmed",
                "start_at": {"$lt": iso(end)},
                "end_at": {"$gt": iso(start)},
            },
            {"_id": 0, "start_at": 1, "end_at": 1},
        ).to_list(1000)

        day_cursor = start.astimezone(CLUB_TIMEZONE).date()
        final_day = (end - timedelta(microseconds=1)).astimezone(CLUB_TIMEZONE).date()
        while day_cursor <= final_day:
            day_start = datetime.combine(day_cursor, datetime.min.time(), tzinfo=CLUB_TIMEZONE).astimezone(timezone.utc)
            day_end = (datetime.combine(day_cursor, datetime.min.time(), tzinfo=CLUB_TIMEZONE) + timedelta(days=1)).astimezone(timezone.utc)

            requested_seconds = max(
                0,
                (min(end, day_end) - max(start, day_start)).total_seconds(),
            )
            reserved_seconds = 0
            for reservation in existing_reservations:
                reservation_start = _ps5_parse_datetime(reservation["start_at"])
                reservation_end = _ps5_parse_datetime(reservation["end_at"])
                reserved_seconds += max(
                    0,
                    (min(reservation_end, day_end) - max(reservation_start, day_start)).total_seconds(),
                )

            used_seconds = float(daily_usage.get(day_cursor.isoformat(), 0) or 0)
            if used_seconds + reserved_seconds + requested_seconds > daily_allowance_seconds:
                remaining_minutes = max(
                    0,
                    int((daily_allowance_seconds - used_seconds - reserved_seconds) // 60),
                )
                raise HTTPException(
                    status_code=400,
                    detail=f"Membership daily limit is 2 hours. Only {remaining_minutes} minute(s) remain for {day_cursor.isoformat()}.",
                )
            day_cursor += timedelta(days=1)

        # A reservation is not a play session: do not consume membership time
        # or charge extra-player fees until the actual session starts.
        amount = 0.0
    elif selected_package:
        amount = float(selected_package.get("price", 0))
    else:
        amount = _fixed_block_price("ps5", int(body.player_count), int(duration_seconds // 60), pricing)

    selected = None
    if body.table_id:
        selected = next((station for station in stations if station["id"] == body.table_id), None)
        if not selected:
            raise HTTPException(status_code=404, detail="Selected PS5 station not found")
        if selected.get("status") == "maintenance":
            raise HTTPException(status_code=409, detail="Selected PS5 station is not available")
        if selected.get("status") == "running" and not await db.sessions.find_one(
            {"table_id": selected["id"], "status": "active", "game_type": "ps5"},
            {"_id": 1}
        ):
            raise HTTPException(status_code=409, detail="Selected PS5 station is not available")
        if not await _ps5_station_is_available(selected["id"], start, end):
            raise HTTPException(status_code=409, detail="Selected PS5 station already has an overlapping booking or active session")
    else:
        for station in stations:
            if station.get("status") == "maintenance":
                continue
            if station.get("status") == "running" and not await db.sessions.find_one(
                {"table_id": station["id"], "status": "active", "game_type": "ps5"},
                {"_id": 1}
            ):
                continue
            if await _ps5_station_is_available(station["id"], start, end):
                selected = station
                break
        if not selected:
            raise HTTPException(status_code=409, detail="No PS5 station is available for this time")

    now = now_utc()
    booking = {
        "id": str(uuid.uuid4()),
        "customer_name": customer_name,
        "phone": (body.phone or "").strip(),
        "table_id": selected["id"],
        "table_number": selected["table_number"],
        "table_name": selected.get("table_name", ""),
        "game_type": "ps5",
        "start_at": iso(start),
        "end_at": iso(end),
        "duration_minutes": int(duration_seconds / 60),
        "player_count": body.player_count,
        "hourly_rate": float(hourly_rate),
        "billing_type": "membership" if membership else ("package" if selected_package else "normal"),
        "membership_id": membership["id"] if membership else None,
        "membership_name": membership.get("member_name") if membership else None,
        "package_id": selected_package["id"] if selected_package else None,
        "package_name": selected_package.get("name") if selected_package else None,
        "amount": amount,
        "payment_due_at_session_end": bool(membership),
        "notes": (body.notes or "").strip(),
        "status": "confirmed",
        "created_at": iso(now),
        "created_by": user["id"],
        "created_by_name": user.get("name", ""),
    }
    await db.ps5_bookings.insert_one(booking.copy())
    return booking


@api.post("/ps5-bookings/{booking_id}/cancel")
async def cancel_ps5_booking(booking_id: str, user=Depends(require_permission("ps5_cancel_booking"))):
    booking = await db.ps5_bookings.find_one({"id": booking_id})
    if not booking:
        raise HTTPException(status_code=404, detail="PS5 booking not found")
    if booking.get("status") != "confirmed":
        raise HTTPException(status_code=400, detail="Booking is already cancelled or completed")

    result = await db.ps5_bookings.update_one(
        {"id": booking_id, "status": "confirmed"},
        {"$set": {
            "status": "cancelled",
            "cancelled_at": iso(now_utc()),
            "cancelled_by": user["id"],
        }}
    )
    if result.modified_count == 0:
        raise HTTPException(status_code=409, detail="Booking was already changed")
    return {"ok": True, "message": "PS5 booking cancelled"}


@api.get("/tables")
async def list_tables(user=Depends(get_current_user)):
    # Session-start access may need a table/station picker even when the staff
    # member does not have the standalone Tables or PS5 sidebar module.
    can_start_sessions = has_permission(user, "sessions_start")
    can_view_tables = has_permission(user, "view_tables") or can_start_sessions
    can_view_ps5 = has_permission(user, "view_ps5") or can_start_sessions
    if not can_view_tables and not can_view_ps5:
        raise HTTPException(status_code=403, detail="Permission denied: view_tables or view_ps5")

    # Apply visibility filtering in MongoDB so staff only receive records
    # they are permitted to see; preserve the previous Python filter semantics.
    table_query = {}
    if not can_view_tables:
        table_query = {"game_type": "ps5"}
    elif not can_view_ps5:
        table_query = {"game_type": {"$ne": "ps5"}}

    tables = await db.tables.find(
        table_query, {"_id": 0}
    ).sort("table_number", 1).to_list(1000)

    for table in tables:
        if table.get("game_type") == "ps5":
            table["table_size"] = "ps5"
            table["supported_games"] = ["ps5"]
        elif not table.get("table_size"):
            # Backward compatibility for tables created before physical table types.
            old_game = table.get("game_type", "snooker")
            table["table_size"] = "small" if old_game in ("pool", "mini_snooker") else "large"
            table["supported_games"] = ["pool", "mini_snooker"] if table["table_size"] == "small" else ["snooker"]
    return tables

@api.post("/tables")
async def create_table(body: TableIn, user=Depends(require_permission("tables_create"))):
    table_number = body.table_number.strip()
    table_name = body.table_name.strip()
    if not table_number or not table_name:
        raise HTTPException(status_code=400, detail="Table number and name are required")
    duplicate = await db.tables.find_one({"table_number": {"$regex": f"^{re.escape(table_number)}$", "$options": "i"}}, {"_id": 1})
    if duplicate:
        raise HTTPException(status_code=409, detail="A table or PS5 station with this number already exists")
    t = {
        "id": str(uuid.uuid4()), "table_number": table_number, "table_name": table_name,
        "table_size": body.table_size, "supported_games": ["snooker"] if body.table_size == "large" else ["pool", "mini_snooker"],
        "hourly_rate": 0.0, "status": body.status, "qr_token": secrets.token_urlsafe(32),
        "created_at": iso(now_utc()),
    }
    await db.tables.insert_one(t.copy())
    return {k: v for k, v in t.items() if k != "_id"}

@api.post("/ps5-stations")
async def create_ps5_station(body: PS5StationIn, user=Depends(require_permission("ps5_stations_create"))):
    table_number = body.table_number.strip()
    table_name = body.table_name.strip()

    if not table_number or not table_name:
        raise HTTPException(status_code=400, detail="Station number and name are required")

    # Check only for a matching number in MongoDB instead of loading every
    # table number into Python. Whitespace is tolerated for legacy records.
    escaped_number = re.escape(table_number)
    duplicate = await db.tables.find_one(
        {
            "table_number": {
                "$regex": f"^\\s*{escaped_number}\\s*$",
                "$options": "i",
            }
        },
        {"_id": 1},
    )
    if duplicate:
        raise HTTPException(
            status_code=409,
            detail="A table or PS5 station with this number already exists",
        )

    station = {
        "id": str(uuid.uuid4()),
        "table_number": table_number,
        "table_name": table_name,
        "hourly_rate": 0.0,
        "status": body.status,
        "game_type": "ps5",
        "qr_token": secrets.token_urlsafe(32),
        "created_at": iso(now_utc()),
    }
    await db.tables.insert_one(station.copy())
    return station


@api.put("/ps5-stations/{station_id}")
async def update_ps5_station(
    station_id: str,
    body: PS5StationUpdate,
    user=Depends(require_permission("ps5_stations_edit")),
):
    station = await db.tables.find_one(
        {"id": station_id, "game_type": "ps5"},
        {"_id": 0},
    )
    if not station:
        raise HTTPException(status_code=404, detail="PS5 station not found")

    update = {
        key: value.strip() if isinstance(value, str) else value
        for key, value in body.model_dump(exclude_unset=True).items()
        if value is not None
    }
    if not update:
        raise HTTPException(status_code=400, detail="No fields to update")

    if "table_number" in update and not update["table_number"]:
        raise HTTPException(status_code=400, detail="Station number is required")
    if "table_name" in update and not update["table_name"]:
        raise HTTPException(status_code=400, detail="Station name is required")

    if "table_number" in update:
        duplicate = await db.tables.find_one(
            {
                "id": {"$ne": station_id},
                "table_number": {
                    "$regex": f"^{__import__('re').escape(update['table_number'])}$",
                    "$options": "i",
                },
            },
            {"_id": 1},
        )
        if duplicate:
            raise HTTPException(
                status_code=409,
                detail="A table or PS5 station with this number already exists",
            )

    if "status" in update:
        active_session = await db.sessions.find_one(
            {"table_id": station_id, "status": "active"},
            {"_id": 1},
        )
        if active_session:
            raise HTTPException(
                status_code=409,
                detail="Cannot change station status while it has an active session",
            )

    await db.tables.update_one({"id": station_id}, {"$set": update})
    updated = await db.tables.find_one({"id": station_id}, {"_id": 0})
    return updated


@api.post("/tables/{table_id}/qr/recreate")
async def recreate_table_qr(table_id: str, user=Depends(get_current_user)):
    table = await db.tables.find_one({"id": table_id}, {"_id": 0, "id": 1, "game_type": 1})
    if not table:
        raise HTTPException(status_code=404, detail="Table or PS5 station not found")
    required_permission = "tables_recreate_qr"
    if not has_permission(user, required_permission):
        raise HTTPException(status_code=403, detail=f"Permission denied: {required_permission}")
    token = secrets.token_urlsafe(32)
    await db.tables.update_one({"id": table_id}, {"$set": {"qr_token": token, "qr_updated_at": iso(now_utc())}})
    return {"table_id": table_id, "qr_token": token}

@api.get("/public/table-qr/{token}/image")
async def public_table_qr_image(token: str, request: Request):
    table = await db.tables.find_one({"qr_token": token}, {"_id": 0, "id": 1})
    if not table:
        raise HTTPException(status_code=404, detail="This table QR code is invalid or has been replaced")
    origin = (request.headers.get("origin") or "").strip().rstrip("/")
    if not origin.startswith(("https://", "http://")):
        origin = str(request.base_url).rstrip("/")
    public_url = f"{origin}/table/{token}"
    qr = qrcode.QRCode(version=None, error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=8, border=4)
    qr.add_data(public_url)
    qr.make(fit=True)
    image = qr.make_image(image_factory=SvgPathImage)
    buffer = BytesIO()
    image.save(buffer)
    svg_data_uri = "data:image/svg+xml;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")
    return {"svg_data_uri": svg_data_uri}

@api.put("/tables/{table_id}")
async def update_table(table_id: str, body: TableUpdate, user=Depends(require_permission("tables_edit"))):
    update = {k: v for k, v in body.model_dump().items() if v is not None}
    if not update:
        raise HTTPException(status_code=400, detail="No fields to update")
    existing = await db.tables.find_one({"id": table_id}, {"_id": 0})
    if not existing:
        raise HTTPException(status_code=404, detail="Table not found")
    if existing.get("game_type") == "ps5":
        raise HTTPException(status_code=400, detail="PS5 stations are managed separately")
    if "table_size" in update:
        update["supported_games"] = ["snooker"] if update["table_size"] == "large" else ["pool", "mini_snooker"]
    res = await db.tables.update_one({"id": table_id}, {"$set": update, "$unset": {"game_type": ""}})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Table not found")
    t = await db.tables.find_one({"id": table_id}, {"_id": 0})
    return t

@api.delete("/tables/{table_id}")
async def delete_table(table_id: str, user=Depends(get_current_user)):
    table = await db.tables.find_one({"id": table_id}, {"_id": 0})
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")

    required_permission = "ps5_stations_delete" if table.get("game_type") == "ps5" else "tables_delete"
    if not has_permission(user, required_permission):
        raise HTTPException(status_code=403, detail=f"Permission denied: {required_permission}")

    if table.get("game_type") == "ps5":
        active_session = await db.sessions.find_one(
            {"table_id": table_id, "status": "active"}, {"_id": 1}
        )
        if active_session:
            raise HTTPException(status_code=409, detail="Cannot delete a PS5 station with an active session")
        future_booking = await db.ps5_bookings.find_one({
            "table_id": table_id,
            "status": "confirmed",
            "end_at": {"$gt": iso(now_utc())},
        }, {"_id": 1})
        if future_booking:
            raise HTTPException(status_code=409, detail="Cancel its future confirmed bookings before deleting this PS5 station")

    res = await db.tables.delete_one({"id": table_id})
    return {"deleted": res.deleted_count}

# ---- Categories ----

@api.get("/categories")
async def list_categories(user=Depends(require_permission("view_snacks"))):
    cached = await get_app_cache("catalogue", "categories")
    if cached is not None:
        return cached
    categories = await db.categories.find({}, {"_id": 0}).sort("name", 1).to_list(100)
    await set_app_cache("catalogue", categories, 60, "categories")
    return categories

@api.post("/categories")
async def create_category(body: CategoryIn, user=Depends(require_permission("snacks_manage_categories"))):
    name = " ".join((body.name or "").strip().split())

    if not name:
        raise HTTPException(status_code=400, detail="Category name is required")

    existing = await db.categories.find_one({
        "name": {"$regex": f"^{__import__('re').escape(name)}$", "$options": "i"}
    })

    if existing:
        raise HTTPException(status_code=400, detail="Category already exists")

    category = {
        "id": str(uuid.uuid4()),
        "name": name,
        "created_at": iso(now_utc())
    }

    await db.categories.insert_one(category.copy())
    await invalidate_app_cache("catalogue", "categories")
    return category


@api.put("/categories/{category_id}")
async def update_category(
    category_id: str,
    body: CategoryIn,
    user=Depends(require_permission("snacks_manage_categories"))
):
    name = " ".join((body.name or "").strip().split())

    if not name:
        raise HTTPException(status_code=400, detail="Category name is required")

    category = await db.categories.find_one({"id": category_id}, {"_id": 0})
    if not category:
        raise HTTPException(status_code=404, detail="Category not found")

    duplicate = await db.categories.find_one({
        "name": {"$regex": f"^{__import__('re').escape(name)}$", "$options": "i"},
        "id": {"$ne": category_id}
    })
    if duplicate:
        raise HTTPException(status_code=400, detail="Category already exists")

    old_name = category["name"]
    await db.categories.update_one(
        {"id": category_id},
        {"$set": {"name": name, "updated_at": iso(now_utc())}}
    )

    # Keep existing menu items assigned to this category after it is renamed.
    if old_name != name:
        await db.snacks.update_many(
            {"category": old_name},
            {"$set": {"category": name}}
        )

    await invalidate_app_cache("catalogue", "categories")
    await invalidate_app_cache("catalogue", "snacks")
    return await db.categories.find_one({"id": category_id}, {"_id": 0})


@api.delete("/categories/{category_id}")
async def delete_category(
    category_id: str,
    user=Depends(require_permission("snacks_manage_categories"))
):
    category = await db.categories.find_one({"id": category_id}, {"_id": 0})
    if not category:
        raise HTTPException(status_code=404, detail="Category not found")

    assigned_count = await db.snacks.count_documents({"category": category["name"]})
    if assigned_count:
        raise HTTPException(
            status_code=400,
            detail=f'Cannot delete "{category["name"]}" because {assigned_count} menu item(s) still use it. Reassign or delete those items first.'
        )

    result = await db.categories.delete_one({"id": category_id})
    if result.deleted_count:
        await invalidate_app_cache("catalogue", "categories")
    return {"deleted": result.deleted_count}

# ---- Snacks ----

@api.get("/snacks")
async def list_snacks(user=Depends(require_permission("view_snacks"))):
    cached = await get_app_cache("catalogue", "snacks")
    if cached is not None:
        return cached
    snacks = await db.snacks.find(
        {},
        {"_id": 0}
    ).sort("name", 1).to_list(1000)
    await set_app_cache("catalogue", snacks, 60, "snacks")
    return snacks

@api.post("/snacks")
async def create_snack(body: SnackIn, user=Depends(require_permission("snacks_create"))):
    s = {"id": str(uuid.uuid4()), **body.model_dump(), "created_at": iso(now_utc())}
    await db.snacks.insert_one(s.copy())
    await invalidate_app_cache("catalogue", "snacks")
    return {k: v for k, v in s.items() if k != "_id"}

@api.put("/snacks/{snack_id}")
async def update_snack(snack_id: str, body: SnackUpdate, user=Depends(require_permission("snacks_edit"))):
    update = {k: v for k, v in body.model_dump().items() if v is not None}
    if not update:
        raise HTTPException(status_code=400, detail="No fields to update")
    res = await db.snacks.update_one({"id": snack_id}, {"$set": update})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Snack not found")
    await invalidate_app_cache("catalogue", "snacks")
    s = await db.snacks.find_one({"id": snack_id}, {"_id": 0})
    return s

@api.delete("/snacks/{snack_id}")
async def delete_snack(snack_id: str, user=Depends(require_permission("snacks_delete"))):
    res = await db.snacks.delete_one({"id": snack_id})
    if res.deleted_count:
        await invalidate_app_cache("catalogue", "snacks")
    return {"deleted": res.deleted_count}

# ---- Public table QR customer experience ----
def _qr_customer_pin_key(session_id: str) -> str:
    return f"sadda_adda:qr_pin:{db.name}:{session_id}"


def _qr_customer_pin_hash(pin: str) -> str:
    # HMAC prevents a leaked PIN hash from being useful as a plain fast hash.
    return hmac.new(JWT_SECRET.encode("utf-8"), pin.encode("ascii"), hashlib.sha256).hexdigest()


async def _cache_qr_customer_pin(session_id: str, pin: str) -> None:
    """Cache only a keyed PIN hash. MongoDB remains the recovery source."""
    if redis_client is None:
        return
    try:
        await redis_client.set(_qr_customer_pin_key(session_id), _qr_customer_pin_hash(pin))
    except Exception:
        logger.warning("QR PIN hash cache write failed for session %s", session_id, exc_info=True)


async def _clear_qr_customer_pin(session_id: str) -> None:
    if redis_client is None:
        return
    started = time.perf_counter()
    try:
        await redis_client.delete(_qr_customer_pin_key(session_id))
    except Exception:
        logger.warning("QR PIN cache cleanup failed for session %s", session_id, exc_info=True)
    finally:
        logger.info(
            "SESSION_END_SUBTIMING operation=qr_pin_cleanup session_id=%s redis_delete_ms=%.2f",
            session_id, (time.perf_counter() - started) * 1000,
        )


def _qr_customer_token(session_id: str, table_id: str) -> str:
    # No fixed expiry: the active MongoDB session is the authority. Every
    # protected request rechecks status and session ID, so ending the session
    # revokes this credential immediately while extensions preserve it.
    return jwt.encode({
        "sub": session_id,
        "table_id": table_id,
        "type": "table_qr_customer",
        "iat": now_utc(),
    }, JWT_SECRET, algorithm=JWT_ALG)

def _decode_qr_customer_token(token: Optional[str], table_id: str):
    if not token:
        raise HTTPException(status_code=401, detail="Verify the table PIN to continue")
    try:
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALG])
    except Exception:
        raise HTTPException(status_code=401, detail="Your table access has expired. Verify the PIN again.")
    if payload.get("type") != "table_qr_customer" or payload.get("table_id") != table_id or not payload.get("sub"):
        raise HTTPException(status_code=403, detail="This access is not valid for this table")
    return payload["sub"]

async def _qr_customer_session(token: str, access_token: Optional[str]):
    table = await db.tables.find_one({"qr_token": token}, {"_id": 0})
    if not table:
        raise HTTPException(status_code=404, detail="This table QR code is invalid or has been replaced")
    session_id = _decode_qr_customer_token(access_token, table["id"])
    session = await db.sessions.find_one({"id": session_id, "table_id": table["id"], "status": "active"}, {"_id": 0})
    if not session:
        raise HTTPException(status_code=409, detail="There is no active session on this table")
    return table, session

def _qr_customer_live_payload(table, session):
    now = now_utc()
    rd_amount = round(float(session.get("rd_amount", 0) or 0), 2)
    if session.get("game_timer_enabled"):
        if session.get("timer_mode") == "countdown":
            elapsed_timer = _dt_seconds_since(session.get("timer_started_at"), now) if not session.get("is_paused") else 0
            remaining_seconds = max(0, int(float(session.get("timer_remaining_seconds") or 0) - elapsed_timer))
        else:
            remaining_seconds = None
        elapsed_seconds = _game_timer_played_seconds(session, now)
        # The timer helper includes the R.D. fee in its total; separate it here
        # so the customer-facing bill breakdown does not count it twice.
        table_amount = max(0.0, round(_game_timer_amount(session, now) - rd_amount, 2))
    else:
        paused_seconds = float(session.get("paused_seconds", 0) or 0)
        if session.get("is_paused") and session.get("pause_started_at"):
            paused_seconds += _dt_seconds_since(session.get("pause_started_at"), now)
        elapsed_seconds = max(0, int((now - datetime.fromisoformat(session["start_time"])).total_seconds() - paused_seconds))
        remaining_seconds = None
        table_amount = float(session.get("membership_extra_player_charge", 0) or 0) if session.get("billing_type") == "membership" else round((elapsed_seconds / 3600) * float(session.get("rate_used", 0) or 0), 2)
    snacks = session.get("snacks", []) or []
    snacks_amount = round(sum(float(x.get("subtotal", 0) or 0) for x in snacks), 2)
    discount = round(max(0.0, float(session.get("discount", 0) or 0)), 2)
    gross_subtotal = round(float(table_amount) + rd_amount + snacks_amount, 2)
    discount = min(discount, gross_subtotal)
    subtotal = round(max(0, gross_subtotal - discount), 2)
    tax_percent = max(0.0, float(session.get("tax_percent", 0) or 0))
    tax_amount = round(subtotal * tax_percent / 100, 2)
    return {
        "table": {"table_name": table.get("table_name"), "table_number": table.get("table_number"), "game_type": session.get("game_type"), "status": "running"},
        "session": {
            "customer_name": session.get("customer_name") or "",
            "start_time": session.get("start_time"),
            "is_paused": bool(session.get("is_paused")),
            "elapsed_seconds": elapsed_seconds,
            "remaining_seconds": remaining_seconds,
            "timer_mode": session.get("timer_mode"),
            "billing_type": session.get("billing_type"),
            "player_count": session.get("player_count"),
            "duration_minutes": session.get("duration_minutes"),
            "table_amount": round(float(table_amount), 2),
            "rd_amount": rd_amount,
            "snacks_amount": snacks_amount,
            "gross_subtotal": gross_subtotal,
            "discount": discount,
            "subtotal": subtotal,
            "tax_percent": tax_percent,
            "tax_amount": tax_amount,
            "total_bill": round(subtotal + tax_amount, 2),
            "snacks": [{"name": x.get("name"), "quantity": x.get("quantity"), "price": round(float(x.get("price", 0) or 0), 2), "subtotal": round(float(x.get("subtotal", 0) or 0), 2)} for x in snacks],
        }
    }

@api.get("/public/table-qr/{token}")
async def public_table_qr_info(token: str):
    table = await db.tables.find_one({"qr_token": token}, {"_id": 0})
    if not table:
        raise HTTPException(status_code=404, detail="This table QR code is invalid or has been replaced")
    active = await db.sessions.find_one({"table_id": table["id"], "status": "active"}, {"_id": 0, "id": 1, "pin_enabled": 1, "session_pin": 1, "game_type": 1})
    if active and (not active.get("session_pin") or len(str(active.get("session_pin") or "")) != 4 or not active.get("pin_enabled")):
        # Backfill/enforce PINs for sessions that were already running before QR PIN enforcement.
        generated_pin = active.get("session_pin") or f"{secrets.randbelow(9000) + 1000:04d}"
        await db.sessions.update_one(
            {"id": active["id"], "status": "active"},
            {"$set": {"session_pin": generated_pin, "pin_enabled": True}}
        )
        active["session_pin"] = generated_pin
        active["pin_enabled"] = True
    if active and active.get("pin_enabled") and active.get("session_pin"):
        await _cache_qr_customer_pin(active["id"], str(active["session_pin"]))
    return {
        "table": {"table_name": table.get("table_name"), "table_number": table.get("table_number"), "game_type": (active or {}).get("game_type") or table.get("game_type") or (table.get("supported_games") or ["snooker"])[0]},
        "status": "running" if active else table.get("status", "available"),
        "pin_required": bool(active and active.get("pin_enabled")),
        "has_active_session": bool(active),
    }

@api.get("/public/table-qr/{token}/basic")
async def public_table_qr_basic(token: str):
    table = await db.tables.find_one({"qr_token": token}, {"_id": 0})
    if not table:
        raise HTTPException(status_code=404, detail="This table QR code is invalid or has been replaced")
    session = await db.sessions.find_one({"table_id": table["id"], "status": "active"}, {"_id": 0})
    if not session:
        return {
            "table": {"table_name": table.get("table_name"), "table_number": table.get("table_number"), "game_type": table.get("game_type") or (table.get("supported_games") or ["snooker"])[0]},
            "status": table.get("status", "available"),
            "has_active_session": False,
        }
    if session.get("game_timer_enabled"):
        session = await _sync_game_timer(session, now_utc())
    now = now_utc()
    if session.get("game_timer_enabled"):
        elapsed_seconds = _game_timer_played_seconds(session, now)
    else:
        paused_seconds = float(session.get("paused_seconds", 0) or 0)
        if session.get("is_paused") and session.get("pause_started_at"):
            paused_seconds += _dt_seconds_since(session.get("pause_started_at"), now)
        elapsed_seconds = max(0, int((now - datetime.fromisoformat(session["start_time"])).total_seconds() - paused_seconds))
    return {
        "table": {"table_name": table.get("table_name"), "table_number": table.get("table_number"), "game_type": session.get("game_type")},
        "status": "running",
        "has_active_session": True,
        "session": {
            "start_time": session.get("start_time"),
            "elapsed_seconds": elapsed_seconds,
            "is_paused": bool(session.get("is_paused")),
        },
    }

@api.post("/public/table-qr/{token}/verify")
async def public_table_qr_verify(token: str, body: TableQrPinVerify):
    table = await db.tables.find_one({"qr_token": token}, {"_id": 0})
    if not table:
        raise HTTPException(status_code=404, detail="This table QR code is invalid or has been replaced")
    session = await db.sessions.find_one({"table_id": table["id"], "status": "active"}, {"_id": 0})
    if not session:
        raise HTTPException(status_code=409, detail="There is no active session on this table")
    if not session.get("pin_enabled") or not session.get("session_pin"):
        raise HTTPException(status_code=400, detail="This session does not use PIN verification")

    # Lockout state is stored in MongoDB so it survives refreshes, Redis
    # restarts, and requests handled by different backend replicas.
    now_ts = time.time()
    locked_until = float(session.get("qr_pin_locked_until_ts") or 0)
    if locked_until > now_ts:
        retry_after = max(1, int(math.ceil(locked_until - now_ts)))
        raise HTTPException(
            status_code=429,
            detail={"message": "Too many incorrect PIN attempts. Please wait before trying again.", "retry_after": retry_after},
            headers={"Retry-After": str(retry_after)},
        )

    expected_hash = None
    if redis_client is not None:
        try:
            expected_hash = await redis_client.get(_qr_customer_pin_key(session["id"]))
        except Exception:
            logger.warning("QR PIN hash cache read failed; using MongoDB fallback", exc_info=True)
    supplied_hash = _qr_customer_pin_hash(body.pin)
    valid_pin = secrets.compare_digest(expected_hash, supplied_hash) if expected_hash else secrets.compare_digest(str(session.get("session_pin") or ""), body.pin)

    if not valid_pin:
        # MongoDB update pipeline makes the fifth failed attempt and the
        # 60-second lock atomic; parallel requests cannot slip through.
        attempt = await db.sessions.find_one_and_update(
            {
                "id": session["id"],
                "status": "active",
                "$or": [
                    {"qr_pin_locked_until_ts": {"$exists": False}},
                    {"qr_pin_locked_until_ts": {"$lte": now_ts}},
                ],
            },
            [{"$set": {
                "qr_pin_failed_attempts": {"$add": [
                    {"$cond": [
                        {"$gt": [{"$ifNull": ["$qr_pin_locked_until_ts", 0]}, 0]},
                        0,
                        {"$ifNull": ["$qr_pin_failed_attempts", 0]},
                    ]},
                    1,
                ]},
            }}, {"$set": {
                "qr_pin_locked_until_ts": {"$cond": [
                    {"$gte": ["$qr_pin_failed_attempts", 5]},
                    now_ts + 60,
                    0,
                ]},
            }}],
            projection={"_id": 0, "qr_pin_failed_attempts": 1, "qr_pin_locked_until_ts": 1},
            return_document=ReturnDocument.AFTER,
        )
        if not attempt:
            latest = await db.sessions.find_one({"id": session["id"]}, {"_id": 0, "qr_pin_locked_until_ts": 1}) or {}
            remaining = max(1, int(math.ceil(float(latest.get("qr_pin_locked_until_ts") or (now_ts + 1)) - time.time())))
            raise HTTPException(status_code=429, detail={"message": "Too many incorrect PIN attempts. Please wait before trying again.", "retry_after": remaining}, headers={"Retry-After": str(remaining)})
        failed_attempts = int(attempt.get("qr_pin_failed_attempts") or 0)
        if failed_attempts >= 5:
            raise HTTPException(
                status_code=429,
                detail={"message": "Five incorrect attempts. PIN entry is locked for 60 seconds.", "retry_after": 60},
                headers={"Retry-After": "60"},
            )
        remaining_attempts = max(0, 5 - failed_attempts)
        raise HTTPException(status_code=401, detail=f"Incorrect PIN. {remaining_attempts} attempt(s) remaining.")

    # A correct PIN clears any previous failed-attempt state.
    await db.sessions.update_one(
        {"id": session["id"], "status": "active"},
        {"$set": {"qr_pin_verified_at": iso(now_utc()), "qr_pin_failed_attempts": 0, "qr_pin_locked_until_ts": 0}},
    )
    await _cache_qr_customer_pin(session["id"], body.pin)
    access_token = _qr_customer_token(session["id"], table["id"])
    session = await db.sessions.find_one({"id": session["id"]}, {"_id": 0})
    if session.get("game_timer_enabled"):
        session = await _sync_game_timer(session, now_utc())
    if session.get("billing_type") == "membership" and not session.get("is_paused"):
        session = await _settle_membership_usage(session, now_utc())
    return {"access_token": access_token, **_qr_customer_live_payload(table, session)}

@api.get("/public/table-qr/{token}/session")
async def public_table_qr_session(token: str, request: Request):
    auth = request.headers.get("authorization", "")
    access_token = auth[7:].strip() if auth.lower().startswith("bearer ") else None
    table, session = await _qr_customer_session(token, access_token)
    if session.get("game_timer_enabled"):
        session = await _sync_game_timer(session, now_utc())
    if session.get("billing_type") == "membership" and not session.get("is_paused"):
        session = await _settle_membership_usage(session, now_utc(), persist=False)
    return _qr_customer_live_payload(table, session)

@api.get("/public/table-qr/{token}/menu")
async def public_table_qr_menu(token: str, request: Request):
    auth = request.headers.get("authorization", "")
    access_token = auth[7:].strip() if auth.lower().startswith("bearer ") else None
    await _qr_customer_session(token, access_token)
    snacks = await db.snacks.find({"stock_quantity": {"$gt": 0}}, {"_id": 0, "id": 1, "name": 1, "category": 1, "price": 1, "stock_quantity": 1}).sort("category", 1).to_list(500)
    return snacks

@api.post("/public/table-qr/{token}/orders")
async def public_table_qr_order(token: str, body: PublicSnackOrder, request: Request):
    auth = request.headers.get("authorization", "")
    access_token = auth[7:].strip() if auth.lower().startswith("bearer ") else None
    table, session = await _qr_customer_session(token, access_token)
    if session.get("is_paused"):
        raise HTTPException(status_code=409, detail="Ordering is unavailable while this session is paused")
    order_items = []
    for requested in body.items:
        snack = await db.snacks.find_one({"id": requested.snack_id}, {"_id": 0})
        if not snack:
            raise HTTPException(status_code=404, detail="A selected menu item is no longer available")
        if int(snack.get("stock_quantity", 0)) < int(requested.quantity):
            raise HTTPException(status_code=409, detail=f"Insufficient stock for {snack.get('name', 'item')}")
        order_items.append({
            "snack_id": snack["id"], "name": snack["name"], "price": float(snack["price"]),
            "quantity": int(requested.quantity), "subtotal": round(float(snack["price"]) * int(requested.quantity), 2),
        })
    order_id = str(uuid.uuid4())
    order = {
        "id": order_id, "session_id": session["id"], "table_id": table["id"],
        "table_number": table.get("table_number"), "table_name": table.get("table_name") or f"Table {table.get('table_number')}",
        "customer_name": session.get("customer_name") or "Walk-in", "items": order_items,
        "total": round(sum(x["subtotal"] for x in order_items), 2),
        "status": "pending", "created_at": iso(now_utc()),
    }
    await db.qr_snack_orders.insert_one(order)
    alert = {k: v for k, v in order.items() if k != "_id"}
    await staff_alert_connections.broadcast({"type": "qr_snack_order", "alert": alert})
    updated = await db.sessions.find_one({"id": session["id"]}, {"_id": 0})
    return {"ok": True, "message": "Order sent to club staff for approval", "order_id": order_id, **_qr_customer_live_payload(table, updated)}


@api.post("/qr-snack-orders/{order_id}/decision")
async def decide_qr_snack_order(order_id: str, body: dict, user=Depends(require_permission("view_sessions"))):
    decision = str(body.get("decision") or "").lower()
    if decision not in ("accepted", "rejected"):
        raise HTTPException(status_code=400, detail="Decision must be accepted or rejected")
    order = await db.qr_snack_orders.find_one({"id": order_id}, {"_id": 0})
    if not order:
        raise HTTPException(status_code=404, detail="QR order not found")
    if order.get("status") != "pending":
        return {"ok": True, "status": order.get("status"), "message": "This order was already handled"}
    claim = await db.qr_snack_orders.update_one({"id": order_id, "status": "pending"}, {"$set": {"status": "processing"}})
    if claim.modified_count != 1:
        latest = await db.qr_snack_orders.find_one({"id": order_id}, {"_id": 0, "status": 1})
        return {"ok": True, "status": (latest or {}).get("status", "processing"), "message": "This order is already being handled"}
    if decision == "accepted":
        # Reserve inventory only when staff accepts the order.
        deducted = []
        required = {}
        for item in order.get("items", []):
            required[item["snack_id"]] = required.get(item["snack_id"], 0) + int(item["quantity"])
        for snack_id, quantity in required.items():
            result = await db.snacks.update_one({"id": snack_id, "stock_quantity": {"$gte": quantity}}, {"$inc": {"stock_quantity": -quantity}})
            if not result.modified_count:
                for restore_id, restore_qty in deducted:
                    await db.snacks.update_one({"id": restore_id}, {"$inc": {"stock_quantity": restore_qty}})
                await db.qr_snack_orders.update_one({"id": order_id, "status": "processing"}, {"$set": {"status": "pending"}})
                raise HTTPException(status_code=409, detail="Insufficient stock. Reject this order or adjust inventory.")
            deducted.append((snack_id, quantity))
        session = await db.sessions.find_one({"id": order["session_id"], "status": "active"}, {"_id": 0})
        if not session:
            for restore_id, restore_qty in deducted:
                await db.snacks.update_one({"id": restore_id}, {"$inc": {"stock_quantity": restore_qty}})
            await db.qr_snack_orders.update_one({"id": order_id, "status": "processing"}, {"$set": {"status": "pending"}})
            raise HTTPException(status_code=409, detail="Session has ended; order cannot be accepted.")
        snacks = list(session.get("snacks", []) or [])
        for item in order.get("items", []):
            existing = next((x for x in snacks if x.get("snack_id") == item["snack_id"]), None)
            if existing:
                existing["quantity"] = int(existing.get("quantity", 0)) + int(item["quantity"])
                existing["subtotal"] = round(existing["quantity"] * float(existing.get("price", 0)), 2)
            else:
                snacks.append({**item, "added_at": iso(now_utc()), "source": "qr", "qr_order_id": order_id})
        await db.sessions.update_one({"id": session["id"], "status": "active"}, {"$set": {
            "snacks": snacks, "snacks_amount": round(sum(float(x.get("subtotal", 0) or 0) for x in snacks), 2)
        }})
    await db.qr_snack_orders.update_one({"id": order_id, "status": "processing"}, {"$set": {
        "status": decision, "decided_at": iso(now_utc()), "decided_by": user.get("name") or user.get("email") or "Staff"
    }})
    await staff_alert_connections.broadcast({"type": "qr_snack_order_decided", "alert": {"id": order_id, "status": decision}})
    return {"ok": True, "status": decision}


@api.get("/qr-snack-orders/pending")
async def pending_qr_snack_orders(user=Depends(require_permission("view_sessions"))):
    orders = await db.qr_snack_orders.find({"status": "pending"}, {"_id": 0}).sort("created_at", 1).to_list(100)
    return orders

# ---- Sessions ----

@api.post("/food-orders")
async def create_food_order(
    body: FoodOrderCreate,
    user=Depends(require_permission("food_orders_create"))
):
    if not body.items:
        raise HTTPException(status_code=400, detail="At least one item is required")
    if body.billing_type == "credit":
        if body.status != "completed":
            raise HTTPException(status_code=400, detail="Only completed Food Only sales can be added to customer credit")
        if not body.credit_customer_id:
            raise HTTPException(status_code=400, detail="Select a credit customer")
        if not body.idempotency_key:
            raise HTTPException(status_code=400, detail="Credit idempotency key is required")
        await _khata_customer_or_404(body.credit_customer_id)

    order_items = []
    total = 0.0

    # Validate quantities before fetching all required snacks in one query.
    for requested_item in body.items:
        if requested_item.quantity <= 0:
            raise HTTPException(
                status_code=400,
                detail="Quantity must be positive"
            )

    requested_snack_ids = list({item.snack_id for item in body.items})
    snack_rows = await db.snacks.find(
        {"id": {"$in": requested_snack_ids}},
        {"_id": 0}
    ).to_list(len(requested_snack_ids))
    snacks_by_id = {snack["id"]: snack for snack in snack_rows}

    for requested_item in body.items:
        snack = snacks_by_id.get(requested_item.snack_id)

        if not snack:
            raise HTTPException(
                status_code=404,
                detail=f"Snack not found: {requested_item.snack_id}"
            )

        stock = int(snack.get("stock_quantity", 0))

        if stock <= 0:
            raise HTTPException(
                status_code=400,
                detail=f"{snack['name']} is out of stock"
            )

        if requested_item.quantity > stock:
            raise HTTPException(
                status_code=400,
                detail=f"Only {stock} item(s) of {snack['name']} available"
            )

        price = float(snack["price"])
        subtotal = price * requested_item.quantity

        order_items.append({
            "snack_id": snack["id"],
            "name": snack["name"],
            "price": price,
            "quantity": requested_item.quantity,
            "subtotal": subtotal,
        })

        total += subtotal

    # Deduct stock atomically to prevent negative inventory.
    # Combine duplicate snack IDs before deduction.
    required_stock = {}

    for item in order_items:
        snack_id = item["snack_id"]
        required_stock[snack_id] = (
            required_stock.get(snack_id, 0) + item["quantity"]
        )

    deducted_stock = []

    for snack_id, quantity in required_stock.items():
        result = await db.snacks.update_one(
            {
                "id": snack_id,
                "stock_quantity": {"$gte": quantity}
            },
            {
                "$inc": {"stock_quantity": -quantity}
            }
        )

        if result.modified_count == 0:
            # Restore stock already deducted in this order.
            for deducted_id, deducted_quantity in deducted_stock:
                await db.snacks.update_one(
                    {"id": deducted_id},
                    {"$inc": {"stock_quantity": deducted_quantity}}
                )

            raise HTTPException(
                status_code=409,
                detail="Insufficient stock. Please refresh and try again."
            )

        deducted_stock.append((snack_id, quantity))

    discount = max(0, min(float(body.discount or 0), total))
    final_total = round(total - discount, 2)
    order_status = body.status
    created_at = iso(now_utc())
    paid_at = created_at if order_status == "completed" else None

    order = {
        "id": str(uuid.uuid4()),
        "customer_name": (body.customer_name or "").strip(),
        "items": order_items,
        "total": round(total, 2),
        "discount": round(discount, 2),
        "final_total": final_total,
        "payment_method": body.payment_method,
        "status": order_status,
        "session_id": None,
        "created_at": created_at,
        "paid_at": paid_at,
        "created_by": user["id"],
        "created_by_name": user.get("name", ""),
    }

    if order_status == "completed":
        order["completed_by"] = user["id"]
        order["completed_by_name"] = user.get("name", "")

    if body.billing_type == "credit":
        if order_status != "completed":
            raise HTTPException(status_code=400, detail="Only completed Food Only sales can be added to customer credit")
        if not body.credit_customer_id:
            raise HTTPException(status_code=400, detail="Select a credit customer")
        if not body.idempotency_key:
            raise HTTPException(status_code=400, detail="Credit idempotency key is required")
        customer = await _khata_customer_or_404(body.credit_customer_id)
        payment_paise = _money_to_paise(body.payment_received)
        if payment_paise < 0 or payment_paise > 10000000000:
            raise HTTPException(status_code=400, detail="Invalid payment amount")
        bill_paise = _money_to_paise(final_total)
        credit_reference = _khata_ref("CRD")
        invoice_id = str(uuid.uuid4())
        now = now_utc()
        payment_result = None
        async with await client.start_session() as mongo_session:
            async with mongo_session.start_transaction():
                await _khata_customer_or_404(body.credit_customer_id, mongo_session)
                duplicate = await db.customer_credit_invoices.find_one(
                    {"idempotency_key": body.idempotency_key}, {"_id": 0}, session=mongo_session
                )
                if duplicate:
                    raise HTTPException(status_code=409, detail="This Food Only sale was already added to customer credit")
                invoice = {
                    "id": invoice_id,
                    "credit_reference": credit_reference,
                    "customer_id": body.credit_customer_id,
                    # Food Only invoices are not linked to a table session.
                    # Leave session_id absent so sparse/partial unique indexes
                    # do not treat multiple null values as the same session.
                    "food_order_id": order["id"],
                    "session_game_type": "food_only",
                    "table_number": "Food Only",
                    "customer_name_at_time": customer.get("name", ""),
                    "amount_paise": bill_paise,
                    "remaining_paise": bill_paise,
                    "status": "open" if bill_paise else "settled",
                    "idempotency_key": body.idempotency_key,
                    "created_at": iso(now),
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }
                await db.customer_credit_invoices.insert_one(invoice, session=mongo_session)
                await db.customer_ledger.insert_one({
                    "id": str(uuid.uuid4()),
                    "transaction_id": credit_reference,
                    "customer_id": body.credit_customer_id,
                    "type": "credit_add",
                    "amount_paise": bill_paise,
                    "invoice_id": invoice_id,
                    "session_id": None,
                    "food_order_id": order["id"],
                    "table_number": "Food Only",
                    "game_type": "food_only",
                    "sequence": 1,
                    "created_at": iso(now),
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)
                advance_applied_paise = await _khata_apply_advance_to_invoice(
                    body.credit_customer_id, invoice_id, bill_paise, user, mongo_session,
                    food_order_id=order["id"], created_at=now,
                )
                if payment_paise > 0:
                    payment_result = await _khata_apply_payment(
                        body.credit_customer_id, payment_paise, body.credit_payment_method,
                        "Food Only sale payment", user, mongo_session,
                        current_invoice_id=invoice_id, idempotency_key=body.idempotency_key,
                        created_at=now, sequence=3,
                    )
                invoice_after = await db.customer_credit_invoices.find_one(
                    {"id": invoice_id}, {"_id": 0, "remaining_paise": 1}, session=mongo_session
                )
                remaining_paise = int((invoice_after or {}).get("remaining_paise", bill_paise) or 0)
                account = await _khata_refresh_account(body.credit_customer_id, mongo_session)
                if payment_result:
                    await db.customer_ledger.update_one(
                        {"id": payment_result["id"]},
                        {"$set": {"outstanding_after_paise": account["outstanding_paise"], "advance_after_paise": account["advance_paise"]}},
                        session=mongo_session,
                    )
                order.update({
                    "billing_type": "credit",
                    "credit_customer_id": body.credit_customer_id,
                    "credit_customer_name": customer.get("name", ""),
                    "credit_reference": credit_reference,
                    "credit_invoice_id": invoice_id,
                    "credit_remaining": _paise_to_money(remaining_paise),
                    "advance_applied_amount": _paise_to_money(advance_applied_paise),
                    "payment_received_amount": _paise_to_money(payment_paise),
                    "payment_method": "split" if payment_paise > 0 and remaining_paise > 0 else (body.credit_payment_method if payment_paise > 0 else "credit"),
                    "paid_at": iso(now) if payment_paise > 0 else None,
                })
                await db.food_orders.insert_one(order.copy(), session=mongo_session)
        order["credit_added"] = _paise_to_money(bill_paise)
        order["credit_remaining"] = _paise_to_money(remaining_paise)
        await invalidate_app_cache_namespace("credit")
        return order

    await db.food_orders.insert_one(order.copy())
    if order_status == "pending":
        await staff_alert_connections.broadcast({"type": "food_order", "alert": order})
    return order

async def _session_with_details(s):
    table = await db.tables.find_one({"id": s["table_id"]}, {"_id": 0})
    s["table"] = table
    s["snacks_total"] = sum(item.get("subtotal", 0) for item in s.get("snacks", []))
    return s

@api.get("/food-orders/pending")
async def list_pending_food_orders(
    user=Depends(require_permission("view_food_orders"))
):
    orders = await db.food_orders.find(
        {"status": "pending"},
        {"_id": 0}
    ).sort("created_at", -1).to_list(200)

    return orders

@api.get("/food-orders/{order_id}")
async def get_food_order(
    order_id: str,
    user=Depends(require_permission("view_food_orders"))
):
    order = await db.food_orders.find_one(
        {"id": order_id},
        {"_id": 0}
    )

    if not order:
        raise HTTPException(
            status_code=404,
            detail="Food order not found"
        )

    return order

@api.post("/food-orders/{order_id}/complete")
async def complete_food_order(
    order_id: str,
    body: dict,
    user=Depends(require_permission("food_orders_complete"))
):
    order = await db.food_orders.find_one(
        {"id": order_id},
        {"_id": 0}
    )

    if not order:
        raise HTTPException(status_code=404, detail="Food order not found")

    if order.get("status") != "pending":
        raise HTTPException(
            status_code=400,
            detail=f"Food order is already {order.get('status')}"
        )

    subtotal = float(order.get("total", 0))
    discount = max(0, min(float(body.get("discount", 0) or 0), subtotal))
    final_total = round(subtotal - discount, 2)
    billing_type = body.get("billing_type", "normal")

    if billing_type not in ("normal", "credit"):
        raise HTTPException(status_code=400, detail="Invalid billing type")

    if billing_type == "credit":
        customer_id = body.get("credit_customer_id")
        idempotency_key = body.get("idempotency_key")
        if not customer_id:
            raise HTTPException(status_code=400, detail="Select a credit customer")
        if not idempotency_key or len(str(idempotency_key)) < 8:
            raise HTTPException(status_code=400, detail="Credit idempotency key is required")
        customer = await _khata_customer_or_404(customer_id)
        payment_paise = _money_to_paise(body.get("payment_received", 0))
        if payment_paise < 0 or payment_paise > 10000000000:
            raise HTTPException(status_code=400, detail="Invalid payment amount")
        payment_method = (body.get("credit_payment_method") or "cash").lower()
        if payment_method not in ("cash", "upi", "card", "bank"):
            raise HTTPException(status_code=400, detail="Invalid credit payment method")

        bill_paise = _money_to_paise(final_total)
        credit_reference = _khata_ref("CRD")
        invoice_id = str(uuid.uuid4())
        now = now_utc()
        payment_result = None

        async with await client.start_session() as mongo_session:
            async with mongo_session.start_transaction():
                await _khata_customer_or_404(customer_id, mongo_session)
                current_order = await db.food_orders.find_one(
                    {"id": order_id, "status": "pending"}, {"_id": 0}, session=mongo_session
                )
                if not current_order:
                    raise HTTPException(status_code=409, detail="Order was already completed or changed")
                duplicate = await db.customer_credit_invoices.find_one(
                    {"idempotency_key": idempotency_key}, {"_id": 0}, session=mongo_session
                )
                if duplicate:
                    raise HTTPException(status_code=409, detail="This Food Only sale was already added to customer credit")

                await db.customer_credit_invoices.insert_one({
                    "id": invoice_id,
                    "credit_reference": credit_reference,
                    "customer_id": customer_id,
                    # Omit session_id for Food Only invoices. The existing
                    # sparse unique session_id index must not index a null value.
                    "food_order_id": order_id,
                    "session_game_type": "food_only",
                    "table_number": "Food Only",
                    "customer_name_at_time": customer.get("name", ""),
                    "amount_paise": bill_paise,
                    "remaining_paise": bill_paise,
                    "status": "open" if bill_paise else "settled",
                    "idempotency_key": idempotency_key,
                    "created_at": iso(now),
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)

                await db.customer_ledger.insert_one({
                    "id": str(uuid.uuid4()),
                    "transaction_id": credit_reference,
                    "customer_id": customer_id,
                    "type": "credit_add",
                    "amount_paise": bill_paise,
                    "invoice_id": invoice_id,
                    "food_order_id": order_id,
                    "table_number": "Food Only",
                    "game_type": "food_only",
                    "sequence": 1,
                    "created_at": iso(now),
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)

                advance_applied_paise = await _khata_apply_advance_to_invoice(
                    customer_id, invoice_id, bill_paise, user, mongo_session,
                    food_order_id=order_id, created_at=now,
                )
                if payment_paise > 0:
                    payment_result = await _khata_apply_payment(
                        customer_id, payment_paise, payment_method,
                        "Food Only sale payment", user, mongo_session,
                        current_invoice_id=invoice_id,
                        idempotency_key=idempotency_key,
                        created_at=now,
                        sequence=3,
                    )

                invoice_after = await db.customer_credit_invoices.find_one(
                    {"id": invoice_id}, {"_id": 0, "remaining_paise": 1}, session=mongo_session
                )
                remaining_paise = int((invoice_after or {}).get("remaining_paise", bill_paise) or 0)
                account = await _khata_refresh_account(customer_id, mongo_session)
                if payment_result:
                    await db.customer_ledger.update_one(
                        {"id": payment_result["id"]},
                        {"$set": {
                            "outstanding_after_paise": account["outstanding_paise"],
                            "advance_after_paise": account["advance_paise"],
                        }},
                        session=mongo_session,
                    )

                updated_fields = {
                    "status": "completed",
                    "discount": round(discount, 2),
                    "final_total": final_total,
                    "billing_type": "credit",
                    "credit_customer_id": customer_id,
                    "credit_customer_name": customer.get("name", ""),
                    "credit_reference": credit_reference,
                    "credit_invoice_id": invoice_id,
                    "credit_remaining": _paise_to_money(remaining_paise),
                    "advance_applied_amount": _paise_to_money(advance_applied_paise),
                    "payment_received_amount": _paise_to_money(payment_paise),
                    "payment_method": "split" if payment_paise > 0 and remaining_paise > 0 else (payment_method if payment_paise > 0 else "credit"),
                    "paid_at": iso(now) if payment_paise > 0 else None,
                    "completed_by": user["id"],
                    "completed_by_name": user.get("name", ""),
                }
                result = await db.food_orders.update_one(
                    {"id": order_id, "status": "pending"},
                    {"$set": updated_fields},
                    session=mongo_session,
                )
                if result.modified_count == 0:
                    raise HTTPException(status_code=409, detail="Order was already completed or changed")

        await invalidate_app_cache_namespace("credit")
        await invalidate_app_cache_namespace("financial_reports")
        return await db.food_orders.find_one({"id": order_id}, {"_id": 0})

    payment_method = body.get("payment_method") or "Cash"
    result = await db.food_orders.update_one(
        {"id": order_id, "status": "pending"},
        {"$set": {
            "status": "completed",
            "discount": round(discount, 2),
            "final_total": final_total,
            "payment_method": payment_method,
            "billing_type": "normal",
            "paid_at": iso(now_utc()),
            "completed_by": user["id"],
            "completed_by_name": user.get("name", ""),
        }}
    )

    if result.modified_count == 0:
        raise HTTPException(status_code=409, detail="Order was already completed or changed")

    await invalidate_app_cache_namespace("financial_reports")
    return await db.food_orders.find_one({"id": order_id}, {"_id": 0})


@api.delete("/food-orders/{order_id}")
async def cancel_food_order(
    order_id: str,
    user=Depends(require_permission("food_orders_cancel"))
):
    order = await db.food_orders.find_one(
        {"id": order_id},
        {"_id": 0}
    )

    if not order:
        raise HTTPException(
            status_code=404,
            detail="Food order not found"
        )

    if order.get("status") != "pending":
        raise HTTPException(
            status_code=400,
            detail="Only pending food orders can be cancelled"
        )

    # Atomically claim the pending order before restoring stock.
    result = await db.food_orders.update_one(
        {
            "id": order_id,
            "status": "pending"
        },
        {
            "$set": {
                "status": "cancelled",
                "cancelled_at": iso(now_utc()),
                "cancelled_by": user["id"],
                "cancelled_by_name": user.get("name", ""),
            }
        }
    )

    if result.modified_count == 0:
        raise HTTPException(
            status_code=409,
            detail="Order was already cancelled or processed."
        )

    # Restore inventory only after successfully claiming cancellation.
    for item in order.get("items", []):
        quantity = int(item.get("quantity", 0))

        if quantity > 0:
            await db.snacks.update_one(
                {"id": item["snack_id"]},
                {"$inc": {"stock_quantity": quantity}}
            )

    return {
        "ok": True,
        "message": "Food order cancelled",
        "order_id": order_id
    }

@api.post("/food-orders/{order_id}/attach")
async def attach_food_order(
    order_id: str,
    session_id: str = Query(...),
    user=Depends(require_permission("food_orders_attach"))
):
    order = await db.food_orders.find_one(
        {"id": order_id},
        {"_id": 0}
    )

    if not order:
        raise HTTPException(
            status_code=404,
            detail="Food order not found"
        )

    if order.get("status") != "pending":
        raise HTTPException(
            status_code=400,
            detail="Only pending food orders can be attached"
        )

    session = await db.sessions.find_one(
        {"id": session_id},
        {"_id": 0}
    )

    if not session:
        raise HTTPException(
            status_code=404,
            detail="Session not found"
        )

    if session.get("status") != "active":
        raise HTTPException(
            status_code=400,
            detail="Session is not active"
        )

    existing_snacks = session.get("snacks", [])
    order_items = order.get("items", [])

    for item in order_items:
        existing_snacks.append({
            "snack_id": item["snack_id"],
            "name": item["name"],
            "price": item["price"],
            "quantity": item["quantity"],
            "subtotal": item["subtotal"],
            "added_at": order.get("created_at", iso(now_utc())),
            "source": "pre_table_order",
            "food_order_id": order_id,
        })

    snacks_amount = sum(
        float(item.get("subtotal", 0))
        for item in existing_snacks
    )

    await db.sessions.update_one(
        {"id": session_id},
        {
            "$set": {
                "snacks": existing_snacks,
                "snacks_amount": round(snacks_amount, 2),
            }
        }
    )

    await db.food_orders.update_one(
        {"id": order_id},
        {
            "$set": {
                "status": "attached",
                "session_id": session_id,
                "attached_at": iso(now_utc()),
                "attached_by": user["id"],
                "attached_by_name": user.get("name", ""),
            }
        }
    )

    updated_session = await db.sessions.find_one(
        {"id": session_id},
        {"_id": 0}
    )

    await _session_with_details(updated_session)

    return {
        "ok": True,
        "message": "Food order attached successfully",
        "order_id": order_id,
        "session": updated_session,
    }

@api.post("/food-orders/{order_id}/start-table")
async def start_table_from_food_order(
    order_id: str,
    body: FoodOrderAttach,
    user=Depends(require_permission("food_orders_start_table"))
):
    # 1. Find the food order
    order = await db.food_orders.find_one(
        {"id": order_id},
        {"_id": 0}
    )

    if not order:
        raise HTTPException(
            status_code=404,
            detail="Food order not found"
        )

    # 2. Only pending orders can start a table
    if order.get("status") != "pending":
        raise HTTPException(
            status_code=400,
            detail=f"Food order is already {order.get('status')}"
        )

    # 3. Verify table exists and is available
    table = await db.tables.find_one(
        {"id": body.table_id},
        {"_id": 0}
    )

    if not table:
        raise HTTPException(
            status_code=404,
            detail="Table not found"
        )

    if table["status"] != "available":
        raise HTTPException(
            status_code=400,
            detail=f"Table is {table['status']}"
        )

    # 4. Start a normal session
    session = await start_session(
        SessionStart(
            table_id=body.table_id,
            game_type=body.game_type,
            customer_name=body.customer_name,
            phone=body.phone,
            notes="",
            billing_type=body.billing_type,
            pricing_mode=body.pricing_mode,
            membership_id=body.membership_id,
            player_count=body.player_count,
            rd_selected=body.rd_selected,
            duration_minutes=body.duration_minutes,
            pin_enabled=body.pin_enabled,
            apply_happy_hour=body.apply_happy_hour,
            happy_hour_rule_id=body.happy_hour_rule_id,
        ),
        user
    )

    # 5. Convert food-order items into session snacks
    snacks = []

    for item in order.get("items", []):
        snacks.append({
            "snack_id": item["snack_id"],
            "name": item["name"],
            "price": float(item["price"]),
            "quantity": int(item["quantity"]),
            "subtotal": float(item["subtotal"]),
        })

    snacks_amount = round(
        sum(item["subtotal"] for item in snacks),
        2
    )

    # 6. Attach snacks to the newly-created session
    await db.sessions.update_one(
        {"id": session["id"]},
        {
            "$set": {
                "snacks": snacks,
                "snacks_amount": snacks_amount
            }
        }
    )

    # 7. Mark food order as attached
    await db.food_orders.update_one(
        {"id": order_id},
        {
            "$set": {
                "status": "attached",
                "session_id": session["id"],
                "attached_at": iso(now_utc()),
                "attached_by": user["id"],
                "attached_by_name": user.get("name", ""),
                "table_id": table["id"],
                "table_number": table["table_number"]
            }
        }
    )

    # 8. Return updated session
    updated_session = await db.sessions.find_one(
        {"id": session["id"]},
        {"_id": 0}
    )

    await _session_with_details(updated_session)

    return updated_session

@api.get("/sessions")
async def list_sessions(
    status: Optional[str] = None,
    user=Depends(require_permission("view_sessions"))
):
    q = {}

    if status:
        q["status"] = status

    rows = await db.sessions.find(
        q,
        {"_id": 0}
    ).sort(
        "start_time",
        -1
    ).to_list(2000)

    if not rows:
        return []

    table_ids = list({
        r["table_id"]
        for r in rows
        if r.get("table_id")
    })

    tables = await db.tables.find(
        {"id": {"$in": table_ids}},
        {"_id": 0}
    ).to_list(len(table_ids))

    table_map = {
        t["id"]: t
        for t in tables
    }

    # Resolve membership records in one batch instead of one MongoDB read
    # per membership session. Keep one timestamp for consistent status values.
    request_now = now_utc()
    membership_ids = list({
        r.get("membership_id")
        for r in rows
        if r.get("billing_type") == "membership" and r.get("membership_id")
    })
    membership_rows = await db.memberships.find(
        {"id": {"$in": membership_ids}},
        {"_id": 0}
    ).to_list(len(membership_ids)) if membership_ids else []
    membership_map = {m["id"]: m for m in membership_rows}

    for r in rows:
        if r.get("billing_type") == "membership":
            membership = membership_map.get(r.get("membership_id"))
            # If an active session references a missing membership, retain the
            # existing 409 behaviour from _settle_membership_usage.
            r = await _settle_membership_usage(
                r,
                request_now,
                membership=membership,
                persist=False,
            )
            if membership:
                r["membership_state"] = await _membership_status(membership, request_now)
        r["table"] = table_map.get(r.get("table_id"))
        r["snacks_total"] = sum(
            item.get("subtotal", 0)
            for item in r.get("snacks", [])
        )

    return rows
def _membership_local_now():
    return now_utc().astimezone(CLUB_TIMEZONE)


def _membership_expiry(activated_at, validity_days=30):
    """Return expiry using the package validity; legacy memberships default to 30 days."""
    return activated_at + timedelta(days=max(1, int(validity_days or 30)))

def _membership_day_key(dt):
    return dt.astimezone(CLUB_TIMEZONE).date().isoformat()


def _membership_total_hours(membership):
    if membership.get("total_hours"):
        return int(membership["total_hours"])
    legacy = {"bronze": 10, "silver": 20, "gold": 30, "platinum": 40}
    return legacy.get(str(membership.get("plan", "")).lower(), 0)


def _membership_plan(plan):
    plans = {
        "bronze": {"monthly_fee": 1099, "total_hours": 10, "daily_minutes": 120},
        "silver": {"monthly_fee": 2199, "total_hours": 20, "daily_minutes": 120},
        "gold": {"monthly_fee": 3199, "total_hours": 30, "daily_minutes": 120},
        "platinum": {"monthly_fee": 4199, "total_hours": 40, "daily_minutes": 120},
    }
    return plans[plan]


async def _settle_membership_usage(session, until=None, membership=None, persist=True):
    """Accrue only unpaused membership play time, split at club-local midnight."""
    if session.get("billing_type") != "membership" or session.get("status") != "active":
        return session
    membership_id = session.get("membership_id")
    cursor_raw = session.get("membership_usage_cursor") or session.get("start_time")
    if not membership_id or not cursor_raw:
        return session
    if membership is None:
        membership = await db.memberships.find_one({"id": membership_id})
    if not membership:
        raise HTTPException(status_code=409, detail="Membership record not found")
    cursor = datetime.fromisoformat(cursor_raw)
    end = until or now_utc()
    requested_end = end
    expiry = datetime.fromisoformat(membership["expires_at"])
    if session.get("is_paused"):
        if now_utc() >= expiry and not session.get("membership_exhausted"):
            await db.sessions.update_one({"id": session["id"]}, {"$set": {"membership_exhausted": True, "pause_reason": "MEMBERSHIP_EXPIRED"}})
            session.update({"membership_exhausted": True, "pause_reason": "MEMBERSHIP_EXPIRED"})
        return session
    if cursor >= expiry:
        expiry_update = {
            "is_paused": True, "pause_started_at": iso(expiry),
            "pause_reason": "MEMBERSHIP_EXPIRED", "membership_exhausted": True,
            "membership_usage_cursor": iso(expiry),
        }
        # Expiry is a terminal membership state, so persist it even when this
        # invocation came from a read-only live projection.
        await db.sessions.update_one({"id": session["id"]}, {"$set": expiry_update})
        session.update(expiry_update)
        return session
    end = min(end, expiry)
    if end <= cursor:
        return session
    usage = dict(membership.get("daily_usage") or {})
    remaining_seconds = (end - cursor).total_seconds()
    point = cursor
    exhausted_at = expiry if requested_end > expiry else None
    daily_cap = min(int(membership.get("daily_minutes", 120)) * 60, 7200)
    total_cap = _membership_total_hours(membership) * 3600
    total_used = sum(float(v or 0) for v in usage.values())
    total_available = max(0.0, total_cap - total_used)
    if total_available <= 0:
        exhausted_at = cursor
    while remaining_seconds > 0 and total_available > 0 and not exhausted_at:
        local_point = point.astimezone(CLUB_TIMEZONE)
        next_midnight_local = (local_point.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1))
        next_midnight_utc = next_midnight_local.astimezone(timezone.utc)
        segment_end = min(end, next_midnight_utc)
        segment_seconds = max(0, (segment_end - point).total_seconds())
        key = _membership_day_key(point)
        already_used = float(usage.get(key, 0))
        available = max(0.0, daily_cap - already_used)
        credited = min(segment_seconds, available, total_available)
        usage[key] = already_used + credited
        total_available -= credited
        if credited < segment_seconds:
            exhausted_at = point + timedelta(seconds=credited)
            break
        if total_available <= 0:
            exhausted_at = point + timedelta(seconds=credited)
            break
        point = segment_end
        remaining_seconds -= segment_seconds
    if not exhausted_at and point == end and end.astimezone(CLUB_TIMEZONE).date() == (end - timedelta(microseconds=1)).astimezone(CLUB_TIMEZONE).date():
        final_key = _membership_day_key(end - timedelta(microseconds=1))
        if float(usage.get(final_key, 0)) >= daily_cap:
            exhausted_at = end
    cursor_to_store = exhausted_at or end
    # Read endpoints can project live usage without writing on every poll.
    # Persist only when explicitly requested or when a cap/expiry is reached,
    # because exhaustion must become a durable paused state.
    should_persist = persist or exhausted_at is not None
    if should_persist:
        await db.memberships.update_one({"id": membership_id}, {"$set": {"daily_usage": usage}})
    membership["daily_usage"] = usage
    session_update = {"membership_usage_cursor": iso(cursor_to_store)}
    if exhausted_at:
        reason = "MEMBERSHIP_EXPIRED" if exhausted_at == expiry else "MEMBERSHIP_EXHAUSTED"
        session_update.update({"is_paused": True, "pause_started_at": iso(exhausted_at), "pause_reason": reason, "membership_exhausted": True})
    if should_persist:
        await db.sessions.update_one({"id": session["id"]}, {"$set": session_update})
    session.update(session_update)
    return session


async def _membership_status(membership, at=None):
    at = at or now_utc()
    local = at.astimezone(CLUB_TIMEZONE)
    key = local.date().isoformat()
    allowance = min(int(membership.get("daily_minutes", 120)), 120) * 60
    usage = membership.get("daily_usage") or {}
    used = float(usage.get(key, 0))
    total_used = sum(float(v or 0) for v in usage.values())
    total_hours = _membership_total_hours(membership)
    total_seconds = total_hours * 3600
    total_remaining = max(0, int(total_seconds - total_used))
    expiry = datetime.fromisoformat(membership["expires_at"])
    expired = at >= expiry or membership.get("status") != "active"
    return {
        "membership_id": membership["id"],
        "member_name": membership.get("member_name", ""),
        "phone": membership.get("phone", ""),
        "plan": membership.get("plan", "").title(),
        "package_name": membership.get("package_name") or membership.get("plan", "").title(),
        "monthly_fee": membership.get("monthly_fee", 0),
        "total_hours": total_hours,
        "total_used_seconds": int(total_used),
        "remaining_total_seconds": total_remaining,
        "daily_minutes": min(int(membership.get("daily_minutes", 120)), 120),
        "expires_at": membership["expires_at"],
        "is_expired": expired,
        "used_seconds_today": int(used),
        "remaining_seconds_today": max(0, int(allowance - used)),
        "as_of": iso(at),
    }


@api.get("/memberships")
async def list_memberships(user=Depends(require_permission("view_memberships"))):
    rows = await db.memberships.find({"status": "active"}, {"_id": 0}).sort("created_at", -1).to_list(1000)
    result = []
    for membership in rows:
        result.append({**membership, **(await _membership_status(membership))})
    return result


@api.post("/memberships")
async def create_membership(body: MembershipCreate, user=Depends(require_permission("memberships_create_member"))):
    name = body.member_name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Member name is required")
    now = _membership_local_now()
    plan = _membership_plan(body.plan)
    membership = {
        "id": str(uuid.uuid4()), "member_name": name, "phone": (body.phone or "").strip(),
        "plan": body.plan, **plan, "activated_at": iso(now),
        "expires_at": iso(_membership_expiry(now)), "status": "active",
        "daily_usage": {}, "created_at": iso(now_utc()), "created_by": user["id"],
    }
    await db.memberships.insert_one(membership.copy())
    await invalidate_app_cache("membership_admin", "overview")
    membership.pop("_id", None)
    return {**membership, **(await _membership_status(membership))}


# ---- Membership administration ----

async def _ensure_membership_packages():
    """One-time bootstrap only. Never recreate packages after an admin deletes them."""
    marker = await db.settings.find_one({"key": "membership_packages_seeded_v2"})
    if marker:
        return

    # If any package already exists, this is an established installation.
    # Mark it initialized rather than recreating deleted defaults.
    if await db.membership_packages.count_documents({}) > 0:
        await db.settings.update_one(
            {"key": "membership_packages_seeded_v2"},
            {"$set": {"key": "membership_packages_seeded_v2", "completed_at": iso(now_utc())}},
            upsert=True,
        )
        return

    now = iso(now_utc())
    plans = [
        ("Bronze", 1099, 10),
        ("Silver", 2199, 20),
        ("Gold", 3199, 30),
        ("Platinum", 4199, 40),
    ]
    for name, price, hours in plans:
        await db.membership_packages.insert_one({
            "id": str(uuid.uuid4()),
            "name": name,
            "price": price,
            "total_hours": hours,
            "daily_minutes": 120,
            "validity_days": 30,
            "description": f"{hours} total hours · max 2 hours/day · valid 30 days",
            "is_active": True,
            "created_at": now,
            "updated_at": now,
        })

    await db.settings.update_one(
        {"key": "membership_packages_seeded_v2"},
        {"$set": {"key": "membership_packages_seeded_v2", "completed_at": iso(now_utc())}},
        upsert=True,
    )


@api.get("/membership-admin/overview")
async def membership_admin_overview(user=Depends(require_permission("view_memberships"))):
    cached = await get_app_cache("membership_admin", "overview")
    if cached is not None:
        return cached

    members = await db.memberships.find({}, {"_id": 0}).to_list(5000)
    now = now_utc()
    active = [m for m in members if m.get("status") == "active" and datetime.fromisoformat(m["expires_at"]) >= now]
    expired = [m for m in members if m.get("status") != "active" or datetime.fromisoformat(m["expires_at"]) < now]
    month_prefix = _membership_local_now().strftime("%Y-%m")
    collected = sum(float(m.get("monthly_fee", 0)) for m in members if str(m.get("activated_at", "")).startswith(month_prefix))
    recent = sorted(members, key=lambda m: m.get("created_at", ""), reverse=True)[:6]
    expiring = sorted([m for m in active if (datetime.fromisoformat(m["expires_at"]) - now).days <= 7], key=lambda m: m.get("expires_at", ""))[:6]
    result = {"total_members": len(members), "active_members": len(active), "expired_members": len(expired),
              "monthly_collection": round(collected, 2), "recent_members": recent, "expiring_soon": expiring}
    # Short TTL also bounds changes caused solely by memberships crossing expiry.
    await set_app_cache("membership_admin", result, 60, "overview")
    return result

# ---- Packages (separate from Memberships) ----
@api.get("/packages")
async def list_packages(user=Depends(require_permission("view_packages"))):
    cached = await get_app_cache("catalogue", "packages")
    if cached is not None:
        return cached
    rows = await db.packages.find({}, {"_id": 0}).sort("created_at", -1).to_list(1000)
    for row in rows:
        row.pop("package_type", None)
        row.pop("play_credits", None)
        row.pop("usage_limit", None)
        row.pop("validity_days", None)
    await set_app_cache("catalogue", rows, 60, "packages")
    return rows

@api.post("/packages")
async def create_package(body: PackageIn, user=Depends(require_permission("packages_manage"))):
    now = iso(now_utc())
    item = {"id": str(uuid.uuid4()), **body.dict(), "created_at": now, "updated_at": now,
            "created_by": user.get("id"), "created_by_name": user.get("name", "")}
    if not item.get("duration_minutes"):
        raise HTTPException(status_code=400, detail="Packages must define an included duration")
    await db.packages.insert_one(item.copy())
    item.pop("_id", None)
    await invalidate_app_cache("catalogue", "packages")
    return item

@api.put("/packages/{package_id}")
async def update_package(package_id: str, body: PackageIn, user=Depends(require_permission("packages_manage"))):
    item = await db.packages.find_one({"id": package_id})
    if not item: raise HTTPException(status_code=404, detail="Package not found")
    values = body.dict()
    if not values.get("duration_minutes"):
        raise HTTPException(status_code=400, detail="Packages must define an included duration")
    values["updated_at"] = iso(now_utc())
    await db.packages.update_one({"id": package_id}, {"$set": values})
    await invalidate_app_cache("catalogue", "packages")
    return await db.packages.find_one({"id": package_id}, {"_id": 0})

@api.delete("/packages/{package_id}")
async def delete_package(package_id: str, user=Depends(require_permission("packages_manage"))):
    if not await db.packages.find_one({"id": package_id}): raise HTTPException(status_code=404, detail="Package not found")
    await db.packages.delete_one({"id": package_id})
    await invalidate_app_cache("catalogue", "packages")
    return {"ok": True}

@api.post("/packages/{package_id}/status")
async def set_package_status(package_id: str, body: dict, user=Depends(require_permission("packages_manage"))):
    active = bool(body.get("is_active"))
    result = await db.packages.update_one({"id": package_id}, {"$set": {"is_active": active, "updated_at": iso(now_utc())}})
    if not result.matched_count: raise HTTPException(status_code=404, detail="Package not found")
    await invalidate_app_cache("catalogue", "packages")
    return {"ok": True, "is_active": active}

@api.get("/package-sales")
async def list_package_sales(user=Depends(require_permission("view_packages"))):
    cached = await get_app_cache("catalogue", "package_sales")
    if cached is not None:
        return cached
    rows = await db.package_sales.find({}, {"_id": 0}).sort("sold_at", -1).to_list(3000)
    await set_app_cache("catalogue", rows, 60, "package_sales")
    return rows

@api.post("/package-sales")
async def sell_package(body: PackageSaleIn, user=Depends(require_permission("packages_sell"))):
    package = await db.packages.find_one({"id": body.package_id, "is_active": True}, {"_id": 0})
    if not package: raise HTTPException(status_code=404, detail="Active package not found")
    if body.amount_paid > float(package.get("price", 0)) + 0.01:
        raise HTTPException(status_code=400, detail="Amount received cannot exceed package price")
    now_dt = now_utc(); now = iso(now_dt)
    expires = now_dt + timedelta(days=int(package.get("validity_days", 30)))
    sale = {"id": str(uuid.uuid4()), "package_id": package["id"], "package_name": package["name"],
        "package_type": package["package_type"], "package_snapshot": package, "customer_name": body.customer_name.strip(),
        "phone": body.phone.strip(), "price": float(package["price"]), "amount_paid": float(body.amount_paid),
        "balance_due": round(float(package["price"])-float(body.amount_paid), 2), "payment_method": body.payment_method,
        "notes": body.notes or "", "credits_total": package.get("play_credits"), "credits_remaining": package.get("play_credits"),
        "usage_count": 0, "usage_limit": package.get("usage_limit"), "duration_minutes": package.get("duration_minutes"), "validity_days": package.get("validity_days", 30),
        "sold_at": now, "expires_at": iso(expires), "status": "active", "sold_by": user.get("id"), "sold_by_name": user.get("name", "")}
    await db.package_sales.insert_one(sale.copy())
    await invalidate_app_cache("catalogue", "package_sales")
    sale.pop("_id", None)
    return sale

@api.get("/membership-admin/packages")
async def membership_packages(
    user=Depends(require_permission("view_memberships"))
):
    cached = await get_app_cache("catalogue", "membership_packages")
    if cached is not None:
        return cached
    rows = await db.membership_packages.find(
        {},
        {"_id": 0}
    ).sort("created_at", -1).to_list(500)
    await set_app_cache("catalogue", rows, 60, "membership_packages")
    return rows


@api.post("/membership-admin/packages")
async def create_membership_package(body: MembershipPackageIn, user=Depends(require_permission("memberships_manage_packages"))):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Package name is required")
    if await db.membership_packages.find_one({"name": {"$regex": f"^{name}$", "$options": "i"}}):
        raise HTTPException(status_code=409, detail="A package with this name already exists")
    now = iso(now_utc())
    item = {"id": str(uuid.uuid4()), **body.dict(), "name": name, "created_at": now, "updated_at": now}
    await db.membership_packages.insert_one(item.copy())
    await invalidate_app_cache("catalogue", "membership_packages")
    item.pop("_id", None)
    return item

@api.put("/membership-admin/packages/{package_id}")
async def update_membership_package(package_id: str, body: MembershipPackageIn, user=Depends(require_permission("memberships_manage_packages"))):
    item = await db.membership_packages.find_one({"id": package_id})
    if not item:
        raise HTTPException(status_code=404, detail="Package not found")
    values = body.dict()
    values["name"] = values["name"].strip()
    values["updated_at"] = iso(now_utc())
    await db.membership_packages.update_one({"id": package_id}, {"$set": values})
    await invalidate_app_cache("catalogue", "membership_packages")
    return await db.membership_packages.find_one({"id": package_id}, {"_id": 0})

@api.post("/membership-admin/packages/{package_id}/activate")
async def activate_membership_package(
    package_id: str,
    user=Depends(require_permission("memberships_manage_packages"))
):
    result = await db.membership_packages.update_one(
        {"id": package_id},
        {
            "$set": {
                "is_active": True,
                "updated_at": iso(now_utc())
            }
        }
    )

    if not result.matched_count:
        raise HTTPException(status_code=404, detail="Package not found")

    await invalidate_app_cache("catalogue", "membership_packages")
    return {
        "ok": True,
        "message": "Package activated"
    }


@api.post("/membership-admin/packages/{package_id}/deactivate")
async def deactivate_membership_package(
    package_id: str,
    user=Depends(require_permission("memberships_manage_packages"))
):
    result = await db.membership_packages.update_one(
        {"id": package_id},
        {
            "$set": {
                "is_active": False,
                "updated_at": iso(now_utc())
            }
        }
    )

    if not result.matched_count:
        raise HTTPException(
            status_code=404,
            detail="Package not found"
        )

    await invalidate_app_cache("catalogue", "membership_packages")
    return {
        "ok": True,
        "message": "Package deactivated"
    }

@api.delete("/membership-admin/packages/{package_id}")
async def delete_membership_package(
    package_id: str,
    user=Depends(require_permission("memberships_manage_packages"))
):
    package = await db.membership_packages.find_one({"id": package_id})

    if not package:
        raise HTTPException(
            status_code=404,
            detail="Package not found"
        )

    # Never delete a package that has been assigned to a member.
    member_count = await db.memberships.count_documents({
        "package_id": package_id
    })

    if member_count > 0:
        raise HTTPException(
            status_code=409,
            detail=f"Cannot delete this package. {member_count} membership record(s) are linked to it. Deactivate it instead."
        )

    await db.membership_packages.delete_one({"id": package_id})
    await invalidate_app_cache("catalogue", "membership_packages")

    return {
        "ok": True,
        "message": "Package deleted successfully"
    }

@api.get("/membership-admin/members")
async def managed_members(user=Depends(require_permission("view_memberships"))):
    rows = await db.memberships.find({}, {"_id": 0}).sort("created_at", -1).to_list(5000)
    result = []
    for m in rows:
        state = await _membership_status(m)
        result.append({**m, **state, "member_id": m.get("member_id", m.get("id"))})
    return result

@api.post("/membership-admin/members")
async def create_managed_member(
    body: ManagedMemberIn,
    user=Depends(require_permission("memberships_create_member"))
):
    package = await db.membership_packages.find_one(
        {"id": body.package_id, "is_active": True},
        {"_id": 0}
    )

    if not package:
        raise HTTPException(status_code=404, detail="Active package not found")

    name = body.member_name.strip()

    if not name:
        raise HTTPException(status_code=400, detail="Member name is required")

    # Guarantee unique member codes at database level
    await db.memberships.create_index(
        "member_id",
        unique=True,
        partialFilterExpression={"member_id": {"$type": "string"}}
    )
    now = _membership_local_now()
    validity_days = int(package.get("validity_days", 30) or 30)
    expiry = _membership_expiry(now, validity_days)

    member = {
        "id": str(uuid.uuid4()),
        "member_name": name,
        "phone": body.phone.strip(),
        "package_id": package["id"],
        "package_name": package["name"],
        "plan": package["name"].lower(),
        "monthly_fee": float(package["price"]),
        "daily_minutes": int(package.get("daily_minutes", 120) or 120),
        "total_hours": int(package["total_hours"]),
        "validity_days": validity_days,
        "payment_method": body.payment_method,
        "payment_amount": round(float(package["price"]), 2),
        "activated_at": iso(now),
        "expires_at": iso(expiry),
        "status": "active",
        "daily_usage": {},
        "created_at": iso(now_utc()),
        "created_by": user["id"]
    }

    # Retry if a randomly generated code already exists
    for attempt in range(20):
        member["member_id"] = f"M{secrets.randbelow(90000) + 10000}"

        try:
            await db.memberships.insert_one(member.copy())
            break
        except DuplicateKeyError:
            if attempt == 19:
                raise HTTPException(
                    status_code=500,
                    detail="Could not generate a unique member ID. Please try again."
                )

    # Record the membership purchase in the same payments collection used by
    # session and food-order payments.
    payment_amount = round(float(package["price"]), 2)
    payment_id = None
    if payment_amount > 0:
        payment_id = str(uuid.uuid4())
        payment_invoice = (
            "MEM-"
            + now_utc().strftime("%Y%m%d")
            + "-"
            + member["id"][:6].upper()
        )
        payment_doc = {
            "id": payment_id,
            "membership_id": member["id"],
            "source_type": "membership",
            "source_id": member["id"],
            "invoice_no": payment_invoice,
            "amount": payment_amount,
            "method": body.payment_method,
            "table_number": "Membership",
            "customer_name": name,
            "package_name": package["name"],
            "created_at": iso(now_utc()),
        }
        try:
            await db.payments.insert_one(payment_doc.copy())
        except Exception:
            # Do not leave a newly-created membership without its payment record.
            await db.memberships.delete_one({"id": member["id"]})
            logger.exception("Failed to record membership payment")
            raise HTTPException(
                status_code=500,
                detail="Membership was not created because its payment could not be recorded. Please try again."
            )
        await invalidate_app_cache_namespace("financial_reports")
        await db.memberships.update_one(
            {"id": member["id"]},
            {"$set": {
                "payment_id": payment_id,
                "payment_invoice": payment_invoice,
                "paid_at": payment_doc["created_at"],
            }}
        )
        member.update({
            "payment_id": payment_id,
            "payment_invoice": payment_invoice,
            "paid_at": payment_doc["created_at"],
        })

    await invalidate_app_cache("membership_admin", "overview")
    member.pop("_id", None)

    return {
        **member,
        **(await _membership_status(member))
    }

@api.put("/membership-admin/members/{member_id}")
async def update_managed_member(
    member_id: str,
    body: ManagedMemberUpdate,
    user=Depends(require_permission("memberships_edit_member"))
):
    values = {
        k: v
        for k, v in body.dict(exclude_unset=True).items()
        if v is not None
    }

    if not values:
        raise HTTPException(status_code=400, detail="No changes supplied")

    if "member_name" in values:
        values["member_name"] = values["member_name"].strip()

        if not values["member_name"]:
            raise HTTPException(status_code=400, detail="Member name is required")

    if "phone" in values:
        values["phone"] = values["phone"].strip()

    # Update package details together
    if "package_id" in values:
        package = await db.membership_packages.find_one(
            {"id": values["package_id"], "is_active": True},
            {"_id": 0}
        )

        if not package:
            raise HTTPException(status_code=404, detail="Active package not found")

        existing_member = await db.memberships.find_one(
            {"id": member_id},
            {"_id": 0, "activated_at": 1}
        )
        if not existing_member:
            raise HTTPException(status_code=404, detail="Member not found")
        activated_at = datetime.fromisoformat(existing_member["activated_at"])
        validity_days = int(package.get("validity_days", 30) or 30)
        values.update({
            "package_name": package["name"],
            "plan": package["name"].lower(),
            "monthly_fee": float(package["price"]),
            "daily_minutes": int(package.get("daily_minutes", 120) or 120),
            "total_hours": int(package["total_hours"]),
            "validity_days": validity_days,
            "expires_at": iso(_membership_expiry(activated_at, validity_days)),
        })

    result = await db.memberships.update_one(
        {"id": member_id},
        {"$set": values}
    )

    if not result.matched_count:
        raise HTTPException(status_code=404, detail="Member not found")

    member = await db.memberships.find_one(
        {"id": member_id},
        {"_id": 0}
    )
    await invalidate_app_cache("membership_admin", "overview")

    return {
        **member,
        **(await _membership_status(member))
    }

@api.delete("/membership-admin/members/{member_id}")
async def delete_managed_member(
    member_id: str,
    user=Depends(require_permission("memberships_delete_member"))
):
    result = await db.memberships.update_one(
        {"id": member_id, "status": {"$ne": "inactive"}},
        {
            "$set": {
                "status": "inactive",
                "deactivated_at": iso(now_utc()),
                "deactivated_by": user["id"]
            }
        }
    )

    if not result.matched_count:
        raise HTTPException(status_code=404, detail="Member not found")

    await invalidate_app_cache("membership_admin", "overview")
    return {"message": "Member deactivated successfully"}


@api.get("/membership-admin/game-records")
async def membership_game_records(
    user=Depends(require_permission("view_memberships")),
    limit: int = Query(500, ge=1, le=2000)
):
    # Fetch actual membership gameplay sessions
    sessions = await db.sessions.find(
        {"billing_type": "membership"},
        {"_id": 0}
    ).sort(
        "start_time", -1
    ).limit(limit).to_list(limit)

    if not sessions:
        return []

    # Fetch all linked membership records in one query
    membership_ids = list({
        s.get("membership_id")
        for s in sessions
        if s.get("membership_id")
    })

    members = await db.memberships.find(
        {"id": {"$in": membership_ids}},
        {"_id": 0}
    ).to_list(len(membership_ids))

    member_map = {
        m["id"]: m
        for m in members
    }

    output = []

    for session in sessions:
        membership = member_map.get(
            session.get("membership_id"), {}
        )

        output.append({
            "id": session.get("id"),
            "membership_id": session.get("membership_id"),

            "member_name": membership.get(
                "member_name",
                session.get("customer_name", "Member")
            ),

            "member_id": membership.get("member_id", ""),

            "plan": session.get(
                "membership_plan",
                membership.get("plan", "")
            ),

            "table_number": session.get("table_number", ""),

            "start_time": session.get("start_time"),
            "end_time": session.get("end_time"),

            "status": session.get("status", "unknown"),

            "duration_minutes": session.get(
                "duration_minutes", 0
            ),

            "membership_exhausted": session.get(
                "membership_exhausted", False
            ),

        })

    return output

# ---- Realtime staff alerts (shared Snooker/PS5 behavior) ----
_timer_alert_task = None
_staff_alert_redis_task = None
STAFF_ALERT_REDIS_CHANNEL = "sadda_adda:staff_alerts:v1"
STAFF_ALERT_INSTANCE_ID = uuid.uuid4().hex


async def _send_web_push(subscription_doc: dict, payload: dict) -> bool:
    """Deliver one Web Push notification without blocking the event loop."""
    if webpush is None or not VAPID_PUBLIC_KEY or not VAPID_PRIVATE_KEY:
        return False
    subscription = subscription_doc.get("subscription") or {}
    try:
        await asyncio.to_thread(
            webpush,
            subscription_info=subscription,
            data=json.dumps(payload, default=str, separators=(",", ":")),
            vapid_private_key=VAPID_PRIVATE_KEY,
            vapid_claims={"sub": VAPID_CLAIMS_EMAIL},
            ttl=120,
        )
        return True
    except Exception as exc:
        status_code = getattr(getattr(exc, "response", None), "status_code", None)
        if status_code in (404, 410):
            await db.push_subscriptions.delete_one({"_id": subscription_doc.get("_id")})
        else:
            logger.warning("Web Push delivery failed for subscription %s: %s", subscription_doc.get("_id"), exc)
        return False


async def _dispatch_staff_alert_push(message: dict, user_ids=None) -> int:
    """Send background notifications to staff authorized for the relevant workflow."""
    if webpush is None or not VAPID_PUBLIC_KEY or not VAPID_PRIVATE_KEY:
        return 0
    alert = message.get("alert") or {}
    event_type = message.get("type")
    if event_type not in {"timer_warning", "session_time_expired", "qr_snack_order", "food_order"}:
        return 0
    required_permission = "view_food_orders" if event_type == "food_order" else "view_sessions"
    if event_type == "timer_warning":
        title = f"Timer Alert – {alert.get('remaining_display', 'Time remaining')}"
        body = f"{alert.get('game_type', 'Game')} · Table {alert.get('table_number', 'Unknown')} · Please inform the customer."
    elif event_type == "session_time_expired":
        title = f"Session Time Expired – {alert.get('game_type', 'Game')}"
        body = f"Table {alert.get('table_number', 'Unknown')} · {alert.get('customer_name', 'Customer')} · Please attend."
    elif event_type == "qr_snack_order":
        title = f"New QR Snack Order · Table {alert.get('table_number', 'Unknown')}"
        items = ", ".join(f"{item.get('name', 'Item')} × {item.get('quantity', 1)}" for item in alert.get("items", []))
        body = f"{alert.get('customer_name', 'Customer')} · {items or 'New order'} · ₹{alert.get('total', 0)}"
    else:
        title = "New Food Only Order"
        items = ", ".join(f"{item.get('name', 'Item')} × {item.get('quantity', 1)}" for item in alert.get("items", []))
        body = f"{alert.get('customer_name', 'Customer')} · {items or 'New order'} · ₹{alert.get('final_total', alert.get('total', 0))}"
    push_payload = {
        "id": alert.get("id") or alert.get("session_id") or uuid.uuid4().hex,
        "title": title,
        "body": body,
        # Use the timer block as the stable notification tag so an extension
        # can replace or close the superseded block's OS notification.
        "tag": (
            f"cueops-timer-{alert.get('timer_block_id') or alert.get('id')}"
            if event_type == "timer_warning"
            else f"cueops-{event_type}-{alert.get('id') or alert.get('session_id') or 'alert'}"
        ),
        "url": "/food-orders" if event_type == "food_order" else "/sessions",
        "type": event_type,
    }
    query = {"user_id": {"$in": list(user_ids)}} if user_ids else {}
    subscriptions = await db.push_subscriptions.find(query).to_list(500)
    if not subscriptions:
        return 0
    user_ids_for_subs = list({item.get("user_id") for item in subscriptions if item.get("user_id")})
    users = await db.users.find({"id": {"$in": user_ids_for_subs}}, {"_id": 0, "password_hash": 0}).to_list(len(user_ids_for_subs))
    allowed = {user.get("id") for user in users if has_permission(user, required_permission)}
    targets = [item for item in subscriptions if item.get("user_id") in allowed]
    results = await asyncio.gather(*[_send_web_push(item, push_payload) for item in targets], return_exceptions=True)
    return sum(result is True for result in results)


async def _dispatch_staff_alert_push_safely(message: dict) -> None:
    try:
        await _dispatch_staff_alert_push(message)
    except Exception:
        logger.exception("Background Web Push dispatch failed")


class StaffAlertConnections:
    """Local WebSocket fanout, with Redis Pub/Sub between backend instances."""
    def __init__(self):
        self.connections = set()

    def connect(self, websocket: WebSocket):
        self.connections.add(websocket)

    def disconnect(self, websocket: WebSocket):
        self.connections.discard(websocket)

    async def broadcast_local(self, payload: dict):
        stale = []
        for connection in tuple(self.connections):
            try:
                await connection.send_json(payload)
            except Exception:
                stale.append(connection)
        for connection in stale:
            self.disconnect(connection)

    async def broadcast(self, payload: dict):
        # Deliver immediately to clients connected to this instance, then fan
        # out to other instances. The origin marker prevents an echo duplicate.
        local_started = time.perf_counter()
        await self.broadcast_local(payload)
        local_ms = (time.perf_counter() - local_started) * 1000
        publish_ms = 0.0
        if redis_client is not None:
            publish_started = time.perf_counter()
            try:
                message = {"origin": STAFF_ALERT_INSTANCE_ID, "payload": payload}
                await redis_client.publish(STAFF_ALERT_REDIS_CHANNEL, json.dumps(message, default=str))
            except Exception:
                # Local delivery has already happened. Redis is an enhancement for
                # cross-instance delivery, not a dependency for the live request.
                logger.exception("Could not publish staff alert to Redis")
            finally:
                publish_ms = (time.perf_counter() - publish_started) * 1000
        # Web Push is an independent background channel. Do not block session
        # completion or billing on third-party push service latency.
        if payload.get("type") in {"timer_warning", "session_time_expired", "qr_snack_order", "food_order"}:
            asyncio.create_task(_dispatch_staff_alert_push_safely(payload))


async def _staff_alert_redis_subscriber():
    """Subscribe continuously and forward alerts to this instance's sockets."""
    while True:
        pubsub = None
        try:
            if redis_client is None:
                await asyncio.sleep(2)
                continue
            pubsub = redis_client.pubsub()
            await pubsub.subscribe(STAFF_ALERT_REDIS_CHANNEL)
            logger.info("Staff alert Redis subscription active")
            while True:
                message = await pubsub.get_message(ignore_subscribe_messages=True, timeout=1.0)
                if not message or message.get("type") != "message":
                    continue
                try:
                    envelope = json.loads(message.get("data") or "{}")
                    if envelope.get("origin") == STAFF_ALERT_INSTANCE_ID:
                        continue
                    payload = envelope.get("payload")
                    if isinstance(payload, dict):
                        await staff_alert_connections.broadcast_local(payload)
                except (ValueError, TypeError, AttributeError):
                    logger.warning("Ignoring malformed staff alert received from Redis")
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Staff alert Redis subscriber interrupted; retrying")
            await asyncio.sleep(2)
        finally:
            if pubsub is not None:
                try:
                    await pubsub.aclose()
                except Exception:
                    logger.debug("Could not close staff alert Redis subscription", exc_info=True)


staff_alert_connections = StaffAlertConnections()


async def _send_timer_alert(alert: dict):
    await staff_alert_connections.broadcast({"type": "timer_warning", "alert": alert})


async def _send_session_time_expired_alert(session: dict, segment: dict):
    """Notify staff that a fixed timer expired; never ends or bills the session."""
    game_type = session.get("game_type") or "snooker"
    alert = {
        "id": f"session-time-expired-{session.get('id')}-{segment.get('id')}",
        "session_id": session.get("id"),
        "game_type": "PS5" if game_type.lower() == "ps5" else game_type.replace("_", " ").title(),
        "table_number": session.get("table_number") or "Unknown",
        "customer_name": session.get("customer_name") or "Customer",
        "expired_at": session.get("timer_expired_at") or iso(now_utc()),
        "message": "Scheduled session time has expired. Please attend to the customer.",
    }
    await staff_alert_connections.broadcast({"type": "session_time_expired", "alert": alert})


@api.get("/push/vapid-public-key")
async def get_push_vapid_public_key(user=Depends(require_permission("view_sessions"))):
    if webpush is None or not VAPID_PUBLIC_KEY or not VAPID_PRIVATE_KEY:
        raise HTTPException(status_code=503, detail="Background push notifications are not configured on the server.")
    return {"public_key": VAPID_PUBLIC_KEY}


@api.post("/push/subscribe")
async def save_push_subscription(body: dict, user=Depends(require_permission("view_sessions"))):
    if webpush is None or not VAPID_PUBLIC_KEY or not VAPID_PRIVATE_KEY:
        raise HTTPException(status_code=503, detail="Background push notifications are not configured on the server.")
    endpoint = body.get("endpoint")
    keys = body.get("keys")
    if not isinstance(endpoint, str) or not endpoint.startswith("https://") or not isinstance(keys, dict) or not keys.get("p256dh") or not keys.get("auth"):
        raise HTTPException(status_code=400, detail="Invalid push subscription.")
    now = iso(now_utc())
    await db.push_subscriptions.update_one(
        {"endpoint": endpoint},
        {"$set": {"user_id": user["id"], "endpoint": endpoint, "subscription": body, "updated_at": now}, "$setOnInsert": {"created_at": now}},
        upsert=True,
    )
    return {"success": True}


@api.post("/push/unsubscribe")
async def remove_push_subscription(body: dict, user=Depends(require_permission("view_sessions"))):
    endpoint = body.get("endpoint")
    if not isinstance(endpoint, str):
        raise HTTPException(status_code=400, detail="Push endpoint is required.")
    await db.push_subscriptions.delete_one({"user_id": user["id"], "endpoint": endpoint})
    return {"success": True}


@api.get("/push/status")
async def get_push_status(user=Depends(require_permission("view_sessions"))):
    """Return non-secret diagnostics for the current user's push setup."""
    configured = bool(webpush is not None and VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY)
    subscription_count = await db.push_subscriptions.count_documents({"user_id": user["id"]})
    return {
        "configured": configured,
        "pywebpush_available": webpush is not None,
        "subscription_count": subscription_count,
        "ready": configured and subscription_count > 0,
    }


@api.post("/push/test")
async def send_push_test(user=Depends(require_permission("view_sessions"))):
    if webpush is None or not VAPID_PUBLIC_KEY or not VAPID_PRIVATE_KEY:
        raise HTTPException(status_code=503, detail="Background push notifications are not configured on the server.")
    count = await _dispatch_staff_alert_push({
        "type": "session_time_expired",
        "alert": {"id": f"push-test-{uuid.uuid4().hex}", "game_type": "Test", "table_number": "Test", "customer_name": user.get("name") or "Staff"},
    }, user_ids=[user["id"]])
    if count == 0:
        raise HTTPException(status_code=404, detail="No active push subscription was found for this user on this device.")
    return {"success": True, "sent": count}


@api.websocket("/ws/alerts")
async def staff_alerts_websocket(websocket: WebSocket):
    # Browsers cannot attach Authorization headers to WebSocket handshakes.
    # Authenticate with the first encrypted WebSocket message instead of a
    # query parameter, which could otherwise be recorded in proxy access logs.
    await websocket.accept()
    try:
        auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        token = auth_message.get("token") if isinstance(auth_message, dict) and auth_message.get("type") == "authenticate" else None
        if not token:
            raise jwt.InvalidTokenError("Missing access token")
        payload = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALG])
        if payload.get("type") != "access":
            raise jwt.InvalidTokenError("Invalid token type")
        user = await db.users.find_one({"id": payload.get("sub")}, {"_id": 0, "password_hash": 0})
        if not user:
            raise jwt.InvalidTokenError("User not found")
    except (jwt.PyJWTError, asyncio.TimeoutError, ValueError, TypeError):
        await websocket.close(code=4401, reason="Not authenticated")
        return

    if not has_permission(user, "view_sessions"):
        await websocket.close(code=4403, reason="Permission denied")
        return

    staff_alert_connections.connect(websocket)
    try:
        # Replay recent alerts after reconnect so a brief network outage does
        # not silently lose an event. The client de-duplicates by stable ID.
        cutoff = iso(now_utc() - timedelta(minutes=10))
        recent_timer_alerts = await db.timer_alerts.find(
            {"created_at": {"$gte": cutoff}}, {"_id": 0}
        ).sort("created_at", -1).to_list(100)
        for alert in reversed(recent_timer_alerts):
            # A warning belongs to one fixed billing segment. Do not replay it
            # after that segment has been superseded by an extension.
            session_id = alert.get("session_id")
            timer_block_id = alert.get("timer_block_id")
            if not session_id or not timer_block_id:
                continue
            active_session = await db.sessions.find_one(
                {"id": session_id, "status": "active", "game_timer_enabled": True},
                {"_id": 0, "timer_mode": 1, "game_billing_segments": 1},
            )
            if not active_session or active_session.get("timer_mode") != "countdown":
                continue
            latest_fixed = next(
                (item for item in reversed(active_session.get("game_billing_segments") or [])
                 if item.get("kind") == "fixed"),
                None,
            )
            if not latest_fixed or latest_fixed.get("id") != timer_block_id:
                continue
            await websocket.send_json({"type": "timer_warning", "alert": alert})

        recent_expired_sessions = await db.sessions.find(
            {"status": "active", "timer_mode": "awaiting_decision", "timer_expiry_alert_sent": True, "timer_expired_at": {"$gte": cutoff}},
            {"_id": 0, "id": 1, "game_type": 1, "table_number": 1, "customer_name": 1, "timer_expired_at": 1, "game_billing_segments": 1},
        ).sort("timer_expired_at", -1).to_list(100)
        for session in reversed(recent_expired_sessions):
            segment = next((x for x in reversed(session.get("game_billing_segments") or []) if x.get("kind") == "fixed"), None)
            if segment:
                game_type = session.get("game_type") or "snooker"
                await websocket.send_json({
                    "type": "session_time_expired",
                    "alert": {
                        "id": f"session-time-expired-{session.get('id')}-{segment.get('id')}",
                        "session_id": session.get("id"),
                        "game_type": "PS5" if game_type.lower() == "ps5" else game_type.replace("_", " ").title(),
                        "table_number": session.get("table_number") or "Unknown",
                        "customer_name": session.get("customer_name") or "Customer",
                        "expired_at": session.get("timer_expired_at"),
                        "message": "Scheduled session time has expired. Please attend to the customer.",
                    },
                })

        if has_permission(user, "view_sessions"):
            pending_qr_orders = await db.qr_snack_orders.find({"status": "pending"}, {"_id": 0}).sort("created_at", 1).to_list(100)
            for order in pending_qr_orders:
                await websocket.send_json({"type": "qr_snack_order", "alert": order})
        while True:
            # Keep the connection alive and detect disconnected clients.
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    except Exception:
        logger.exception("Staff alerts WebSocket failed")
    finally:
        staff_alert_connections.disconnect(websocket)


def _timer_alert_remaining(session, segment, now):
    duration = int(segment.get("duration_seconds") or int(segment.get("duration_minutes") or 0) * 60)
    if duration <= 0:
        return None, None
    elapsed = float(segment.get("played_seconds", 0) or 0)
    if segment.get("started_at") and not session.get("is_paused"):
        elapsed += _dt_seconds_since(segment.get("started_at"), now)
    remaining = max(0, int(math.ceil(duration - elapsed)))
    # The warning is a single exact 05:00 event. A block that starts at
    # five minutes or less must never generate this warning.
    return remaining, 300 if duration > 300 else None


async def _scan_timer_alerts_once():
    now = now_utc()
    cursor = db.sessions.find(
        {"status": "active", "game_timer_enabled": True, "timer_mode": {"$in": ["countdown", "awaiting_decision"]}},
        {"_id": 0, "id": 1, "game_type": 1, "table_number": 1, "customer_name": 1, "is_paused": 1, "game_timer_enabled": 1, "timer_mode": 1, "timer_started_at": 1, "timer_remaining_seconds": 1, "timer_expired_at": 1, "timer_expiry_alert_sent": 1, "game_billing_segments": 1}
    )
    async for session in cursor:
        # Persist expiry using the existing timer worker. This does not end the
        # session, create a bill, or alter its active status.
        if session.get("timer_mode") == "countdown" and not session.get("is_paused"):
            session = await _sync_game_timer(session, now)

        segments = session.get("game_billing_segments") or []
        segment = next((x for x in reversed(segments) if x.get("kind") == "fixed"), None)
        if not segment or not segment.get("id"):
            continue

        # A separate one-time event tells staff the fixed block has expired.
        # Atomic marker prevents duplicate broadcasts if multiple workers race.
        if session.get("timer_mode") == "awaiting_decision" and not session.get("timer_expiry_alert_sent"):
            marker = await db.sessions.update_one(
                {"id": session["id"], "status": "active", "timer_mode": "awaiting_decision", "timer_expiry_alert_sent": {"$ne": True}},
                {"$set": {"timer_expiry_alert_sent": True}},
            )
            if marker.modified_count:
                session["timer_expiry_alert_sent"] = True
                await _send_session_time_expired_alert(session, segment)

        # Send one warning only on the exact 05:00 observation. Blocks that
        # began at <= 05:00 are excluded by _timer_alert_remaining.
        remaining, threshold = _timer_alert_remaining(session, segment, now)
        if remaining is None or threshold is None or remaining != 300:
            continue
        alert = {
            "id": str(uuid.uuid4()), "timer_block_id": segment["id"],
            "session_id": session["id"],
            "game_type": "PS5" if (session.get("game_type") or "").lower() == "ps5" else (session.get("game_type") or "snooker").replace("_", " ").title(),
            "table_number": session.get("table_number") or "Unknown",
            "remaining_seconds": remaining,
            "remaining_display": f"{remaining // 60:02d}:{remaining % 60:02d}",
            "message": "Please inform the customer.", "created_at": iso(now),
        }
        try:
            await db.timer_alerts.insert_one(alert)
        except DuplicateKeyError:
            continue
        await _send_timer_alert(alert)


async def _timer_alert_worker():
    while True:
        try:
            await _scan_timer_alerts_once()
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("Timer alert scan failed")
        await asyncio.sleep(1)


@api.get("/timer-alerts/pending")
async def pending_timer_alerts(user=Depends(require_permission("view_sessions"))):
    # Filter undelivered alerts in MongoDB. Avoid transferring thousands of
    # delivery IDs to Python and building a potentially large $nin condition.
    pipeline = [
        {
            "$lookup": {
                "from": db.timer_alert_deliveries.name,
                "let": {"alert_id": "$id"},
                "pipeline": [
                    {
                        "$match": {
                            "$expr": {
                                "$and": [
                                    {"$eq": ["$alert_id", "$$alert_id"]},
                                    {"$eq": ["$user_id", user["id"]]},
                                ]
                            }
                        }
                    },
                    {"$limit": 1},
                    {"$project": {"_id": 1}},
                ],
                "as": "user_delivery",
            }
        },
        {"$match": {"user_delivery": {"$eq": []}}},
        {"$sort": {"created_at": 1}},
        {"$limit": 100},
        {"$project": {"user_delivery": 0, "_id": 0}},
    ]
    return await timed_dashboard_query(
        "timer_alerts_pending",
        db.timer_alerts.aggregate(pipeline).to_list(100),
    )


@api.post("/timer-alerts/{alert_id}/claim")
async def claim_timer_alert(alert_id: str, user=Depends(require_permission("view_sessions"))):
    alert = await db.timer_alerts.find_one({"id": alert_id}, {"_id": 0})
    if not alert:
        raise HTTPException(status_code=404, detail="Timer alert not found")
    try:
        await db.timer_alert_deliveries.insert_one({"alert_id": alert_id, "user_id": user["id"], "claimed_at": iso(now_utc())})
    except DuplicateKeyError:
        return {"claimed": False, "alert": None}
    return {"claimed": True, "alert": alert}


@api.get("/sessions/active")
async def active_sessions(user=Depends(require_permission("view_sessions"))):
    rows = await db.sessions.find(
        {"status": "active"},
        {
            "_id": 0,
            "id": 1,
            "table_id": 1,
            "table_number": 1,
            "customer_name": 1,
            "session_pin": 1,
            "pin_enabled": 1,
            "start_time": 1,
            "status": 1,
            "is_paused": 1,
            "pause_started_at": 1,
            "paused_seconds": 1,
            "pause_reason": 1,
            "snacks": 1,
            "duration_minutes": 1,
            "rate_used": 1,
            "table_amount": 1,
            "discount": 1,
            "tax_percent": 1,
            "tax_amount": 1,
            "grand_total": 1,
            "billing_type": 1,
            "membership_id": 1,
            "membership_usage_cursor": 1,
            "membership_exhausted": 1,
            "game_type": 1,
            "game_timer_enabled": 1,
            # Sessions.jsx needs the saved pricing matrix to display the
            # correct Continue normally rate for this game and player count.
            "pricing_snapshot": 1,
            "player_count": 1,
            "rd_selected": 1,
            "rd_amount": 1,
            "game_billing_segments": 1,
            "timer_mode": 1,
            "timer_remaining_seconds": 1,
            "timer_started_at": 1,
            "timer_expired_at": 1,
            # Sessions.jsx displays the promotion from /sessions/active.
            # Explicit MongoDB projections must include these fields or the
            # promotion appears missing even though it was saved at start.
            "happy_hour": 1,
            "happy_hour_discount_amount": 1
        }
    ).to_list(1000)

    if not rows:
        return []

    table_ids = list({
        r["table_id"]
        for r in rows
        if r.get("table_id")
    })

    tables = await db.tables.find(
        {"id": {"$in": table_ids}},
        {"_id": 0}
    ).to_list(len(table_ids))

    table_map = {
        t["id"]: t
        for t in tables
    }

    # Fetch all memberships used by active sessions in one database round trip.
    # The membership code enforces one record per member_id; the active-session
    # records are then associated by their membership_id.
    membership_ids = list({
        r.get("membership_id")
        for r in rows
        if r.get("billing_type") == "membership" and r.get("membership_id")
    })
    memberships = await db.memberships.find(
        {"id": {"$in": membership_ids}},
        {"_id": 0},
    ).to_list(len(membership_ids)) if membership_ids else []
    membership_map = {m["id"]: m for m in memberships}

    for r in rows:
        if r.get("game_timer_enabled"):
            r = await _sync_game_timer(r, now_utc())
        membership = membership_map.get(r.get("membership_id")) if r.get("billing_type") == "membership" else None
        if r.get("billing_type") == "membership" and not r.get("is_paused"):
            r = await _settle_membership_usage(r, now_utc(), membership=membership, persist=False)
        if membership:
            r["membership_state"] = await _membership_status(membership)
        r["table"] = table_map.get(r.get("table_id"))
        r["snacks_total"] = sum(
            float(item.get("subtotal", 0))
            for item in r.get("snacks", [])
        )

        rate = float(r.get("rate_used", 0))
        now = now_utc()
        start_dt = datetime.fromisoformat(r["start_time"])
        paused_seconds = float(r.get("paused_seconds", 0) or 0)
        if r.get("is_paused") and r.get("pause_started_at"):
            paused_seconds += max(
                0,
                (now - datetime.fromisoformat(r["pause_started_at"])).total_seconds(),
            )
        elapsed_seconds = max(
            0,
            (now - start_dt).total_seconds() - paused_seconds,
        )
        table_amount = (elapsed_seconds / 3600.0) * rate

        if r.get("game_timer_enabled"):
            r["table_amount"] = _game_timer_amount(r, now_utc())
            r["timer_played_seconds"] = _game_timer_played_seconds(r, now_utc())
        else:
            r["table_amount"] = float(r.get("membership_extra_player_charge", 0)) if r.get("billing_type") == "membership" else round(table_amount, 2)

    return rows


@api.get("/sessions/{session_id}")
async def get_session(session_id: str, user=Depends(require_permission("view_sessions"))):
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not s:
        raise HTTPException(status_code=404, detail="Session not found")

    # Settle membership usage before returning an active invoice/preview so the
    # invoice reads the same persisted credit ledger as the membership module.
    if s.get("billing_type") == "membership" and s.get("status") == "active" and not s.get("is_paused"):
        s = await _settle_membership_usage(s, now_utc(), persist=False)

    await _session_with_details(s)

    if s.get("billing_type") == "membership" and s.get("membership_id"):
        membership = await db.memberships.find_one(
            {"id": s["membership_id"]},
            {"_id": 0},
        )
        if membership:
            s["membership_state"] = await _membership_status(membership)

    return s

@api.delete("/sessions/{session_id}")
async def clear_session(
    session_id: str,
    user=Depends(require_permission("sessions_clear"))
):
    # Separate permission required to permanently clear sessions
    if not has_permission(user, "sessions_clear"):
        raise HTTPException(
            status_code=403,
            detail="You don't have permission to clear sessions"
        )
    # Find the session
    s = await db.sessions.find_one(
        {"id": session_id},
        {"_id": 0}
    )

    if not s:
        raise HTTPException(
            status_code=404,
            detail="Session not found"
        )

    # Only active sessions can be cleared
    if s.get("status") != "active":
        raise HTTPException(
            status_code=400,
            detail="Only active sessions can be cleared"
        )

    # -----------------------------------------
    # 1. Restore snacks back to inventory
    # -----------------------------------------
    # Atomically claim the active session before restoring inventory.
    result = await db.sessions.delete_one({
        "id": session_id,
        "status": "active"
    })

    if result.deleted_count == 0:
        raise HTTPException(
            status_code=409,
            detail="Session was already cleared or changed"
        )

    # Restore snacks only after successfully claiming the session.
    for item in s.get("snacks", []):
        snack_id = item.get("snack_id")
        quantity = int(item.get("quantity", 0))

        if snack_id and quantity > 0:
            await db.snacks.update_one(
                {"id": snack_id},
                {"$inc": {"stock_quantity": quantity}}
            )
    # -----------------------------------------
    # 2. Make the table available again
    # -----------------------------------------
    await db.tables.update_one(
        {"id": s["table_id"]},
        {"$set": {"status": "available"}}
    )

    # -----------------------------------------
    # 4. Delete any payment records if they exist
    # -----------------------------------------
    await db.payments.delete_many({
        "session_id": session_id
    })

    return {
    "ok": True,
    "message": "Session cleared successfully",
    "session_id": session_id,
    "table_id": s["table_id"],
    "table_number": s["table_number"]
}

@api.post("/sessions/start")
async def start_session(body: SessionStart, user=Depends(require_permission("sessions_start"))):
    table = await db.tables.find_one(
    {"id": body.table_id},
    {"_id": 0}
)

    if not table:
        raise HTTPException(
            status_code=404,
            detail="Table not found"
        )

    
    is_ps5_table = table.get("game_type") == "ps5"
    if is_ps5_table:
        game_type = "ps5"
    else:
        table_size = table.get("table_size") or ("small" if table.get("game_type") in ("pool", "mini_snooker") else "large")
        supported_games = table.get("supported_games") or (["pool", "mini_snooker"] if table_size == "small" else ["snooker"])
        game_type = body.game_type or ("snooker" if table_size == "large" else "pool")
        if game_type not in supported_games:
            raise HTTPException(status_code=400, detail=f"{game_type.replace('_', ' ').title()} is not supported on this table")
    selected_package = None
    package_sale = None  # legacy compatibility only; new sessions use the package catalogue directly.
    if body.billing_type == "package":
        if body.membership_id:
            raise HTTPException(status_code=400, detail="Packages cannot be combined with membership billing")
        if not body.package_id:
            raise HTTPException(status_code=400, detail="Select a package")
        selected_package = await db.packages.find_one({"id": body.package_id, "is_active": True}, {"_id": 0})
        if not selected_package:
            raise HTTPException(status_code=404, detail="Active package not found")
        allowed_games = selected_package.get("games") or []
        if allowed_games and game_type not in allowed_games:
            raise HTTPException(status_code=400, detail="This package cannot be used for the selected game")
        table_types = selected_package.get("table_types") or []
        if table_types and table.get("table_name") not in table_types and table.get("table_number") not in table_types:
            raise HTTPException(status_code=400, detail="This package is not available for this table")
        if selected_package.get("player_limit") and int(body.player_count or 1) > int(selected_package["player_limit"]):
            raise HTTPException(status_code=400, detail="Player count exceeds this package's limit")
        if selected_package.get("duration_minutes"):
            body.duration_minutes = int(selected_package["duration_minutes"])
        if selected_package.get("player_limit"):
            body.player_count = int(selected_package["player_limit"])
        if not selected_package.get("duration_minutes"):
            raise HTTPException(status_code=400, detail="This package needs an included duration before it can be used for a session")
        body.rd_selected = False
        body.apply_happy_hour = False
    elif body.package_sale_id:
        raise HTTPException(status_code=400, detail="Customer package sales are no longer used. Select a package from the catalogue.")

    linked_booking = None
    ps5_auto_end_at = None
    ps5_auto_end_booking_id = None
    if game_type == "ps5":
        await _ps5_mark_no_shows()
        if body.booking_id:
            linked_booking = await db.ps5_bookings.find_one(
                {"id": body.booking_id, "status": "confirmed", "table_id": table["id"]},
                {"_id": 0}
            )
            if not linked_booking:
                raise HTTPException(status_code=404, detail="Confirmed PS5 booking not found for this station")
            # Early starts are allowed. Starting the booked session consumes
            # membership only from this actual start timestamp.
            body.duration_minutes = int(linked_booking.get("duration_minutes") or body.duration_minutes or 60)
            # PS5 reservations are quoted and stored using the fixed-duration
            # matrix. Carry that same mode into the live session so the final
            # bill cannot silently switch to time-based rates.
            if not linked_booking.get("membership_id") and not linked_booking.get("package_id"):
                body.pricing_mode = "fixed_duration"
            if linked_booking.get("package_id"):
                body.billing_type = "package"
                body.package_id = linked_booking["package_id"]
            if linked_booking.get("membership_id"):
                if body.billing_type != "membership":
                    raise HTTPException(status_code=400, detail="This reservation is linked to a membership")
                if body.membership_id and body.membership_id != linked_booking["membership_id"]:
                    raise HTTPException(status_code=400, detail="Selected membership does not match this booking")
                body.membership_id = linked_booking["membership_id"]
        else:
            # Walk-ins are allowed until the exact start time of the earliest confirmed reservation.
            now_for_cutoff = now_utc()
            future_bookings = await db.ps5_bookings.find({
                "table_id": table["id"], "status": "confirmed",
                "start_at": {"$gt": iso(now_for_cutoff)}
            }, {"_id": 0}).sort("start_at", 1).to_list(100)
            if future_bookings:
                next_booking = future_bookings[0]
                reservation_start = _ps5_parse_datetime(next_booking["start_at"])
                ps5_auto_end_at = reservation_start
                if ps5_auto_end_at <= now_for_cutoff:
                    reservation_label = reservation_start.astimezone(CLUB_TIMEZONE).strftime("%I:%M %p").lstrip("0")
                    raise HTTPException(status_code=409, detail=f"Walk-ins are closed for this station because the next reservation starts at {reservation_label}.")
                ps5_auto_end_booking_id = next_booking["id"]
    pricing = await _get_game_pricing()
    # Keep the actual session start (used for history and promotion eligibility)
    # separate from the live timer anchor (when the staff member submits Start).
    timer_anchor_at = now_utc()
    session_started_at = timer_anchor_at
    adjusted_elapsed_seconds = 0
    if body.actual_start_time:
        setting = await db.settings.find_one({"key": "adjust_timing"}, {"_id": 0, "value": 1})
        adjust = (setting or {}).get("value") or {}
        game_settings = adjust.get("games") if isinstance(adjust.get("games"), dict) else {}
        game_enabled = bool(game_settings.get(game_type, adjust.get("enabled", False)))
        if not game_enabled:
            raise HTTPException(status_code=400, detail=f"Adjust Timing is disabled for {game_type}")
        try:
            requested_local = datetime.fromisoformat(body.actual_start_time)
            if requested_local.tzinfo is None:
                requested_local = requested_local.replace(tzinfo=CLUB_TIMEZONE)
            else:
                requested_local = requested_local.astimezone(CLUB_TIMEZONE)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="Enter a valid actual start time")
        current_local = session_started_at.astimezone(CLUB_TIMEZONE)
        if requested_local > current_local:
            raise HTTPException(status_code=400, detail="Actual start time cannot be in the future")
        if requested_local.date() != current_local.date():
            raise HTTPException(status_code=400, detail="Actual start time must be from today")
        if body.billing_type != "normal":
            raise HTTPException(status_code=400, detail="Adjust Timing is only available for normal billing")
        session_started_at = requested_local.astimezone(timezone.utc)
        adjusted_elapsed_seconds = max(
            0, int((timer_anchor_at - session_started_at).total_seconds())
        )
    eligible_happy_hour = (
        await _active_happy_hour(game_type, session_started_at, int(body.duration_minutes or 30), int(body.player_count or 2), body.pricing_mode)
        if body.billing_type == "normal" and body.apply_happy_hour
        else None
    )
    happy_hour = (
        eligible_happy_hour
        if eligible_happy_hour and (
            not body.happy_hour_rule_id
            or eligible_happy_hour.get("id") == body.happy_hour_rule_id
        )
        else None
    )
    if body.apply_happy_hour and body.billing_type == "normal" and not happy_hour:
        raise HTTPException(
            status_code=409,
            detail="The Happy Hours promotion is no longer active. Check the current promotion and try again.",
        )
    game_timer_enabled = body.billing_type in ("normal", "package") and game_type in ("snooker", "mini_snooker", "pool", "ps5")
    game_config = (pricing.get("game_configs") or {}).get(game_type) or {}
    if body.billing_type == "normal":
        enabled_modes = game_config.get("enabled_modes") or ["time_based", "fixed_duration"]
        if body.pricing_mode not in enabled_modes:
            raise HTTPException(status_code=400, detail="This pricing mode is disabled for the selected game")
    duration = int(body.duration_minutes or 30)
    if game_timer_enabled:
        if body.billing_type == "normal" and body.pricing_mode == "fixed_duration":
            allowed_durations = ((game_config.get("fixed_duration") or {}).get("durations") or [])
            if duration not in allowed_durations:
                raise HTTPException(status_code=400, detail="Choose a configured session duration for this game")
        configured_players = set(str(key) for key in (((game_config.get("time_based") or {}).get("players") or {})))
        if game_type == "ps5":
            if not 1 <= int(body.player_count or 1) <= 4:
                raise HTTPException(status_code=400, detail="PS5 supports 1 to 4 players")
        elif str(int(body.player_count or 2)) not in configured_players:
            raise HTTPException(status_code=400, detail="Choose a configured player count for this game")
    membership = None
    if body.billing_type == "membership":
        if game_type != "ps5":
            raise HTTPException(status_code=400, detail="Membership can only be used for PS5 sessions")
        if not 1 <= int(body.player_count or 1) <= 4:
            raise HTTPException(status_code=400, detail="PS5 membership supports 1 to 4 players")
        if not body.membership_id:
            raise HTTPException(status_code=400, detail="Select a membership")
        membership = await db.memberships.find_one({"id": body.membership_id, "status": "active"}, {"_id": 0})
        if not membership:
            raise HTTPException(status_code=404, detail="Active membership not found")
        membership_state = await _membership_status(membership)
        if membership_state["is_expired"]:
            raise HTTPException(status_code=400, detail="Membership has expired")
        if membership_state["remaining_seconds_today"] <= 0:
            raise HTTPException(status_code=400, detail="Today's 2-hour membership allowance is exhausted")
        if membership_state["remaining_total_seconds"] <= 0:
            raise HTTPException(status_code=400, detail="All purchased membership hours have been used")
        if await db.sessions.find_one({"membership_id": body.membership_id, "status": "active"}):
            raise HTTPException(status_code=409, detail="This member already has an active session")
    membership_player_charge = ({1: 0, 2: 70, 3: 170, 4: 240}.get(int(body.player_count or 1), 0) if membership else 0)
    # Anchor the live countdown as close as possible to session creation, after
    # validation and membership lookups have completed.
    timer_anchor_at = now_utc()
    adjusted_elapsed_seconds = (
        max(0, int((timer_anchor_at - session_started_at).total_seconds()))
        if body.actual_start_time else 0
    )
    effective_timer_seconds = int(duration * 60) if game_timer_enabled else 0
    # A fixed block starts counting down from the remaining duration at the
    # moment staff confirms the session. The backdated start is already
    # accounted for here, so it must not also be subtracted by the live timer.
    if (
        game_timer_enabled
        and body.billing_type == "normal"
        and body.pricing_mode == "fixed_duration"
        and body.actual_start_time
    ):
        effective_timer_seconds = max(0, effective_timer_seconds - adjusted_elapsed_seconds)
        if effective_timer_seconds <= 0:
            raise HTTPException(
                status_code=400,
                detail="The selected fixed session duration has already elapsed. Choose a longer duration or a later start time.",
            )
    initial_billing_segments = []
    timer_mode = None
    timer_started_at = None
    if game_timer_enabled:
        if body.billing_type == "normal" and body.pricing_mode == "time_based":
            # Continue Normally: start at 00:00 and bill only for actual elapsed time.
            # Store the selected billing unit/rate so later settings edits cannot
            # silently change the price of this already-running session.
            rate_per_minute = _time_based_rate(game_type, int(body.player_count or 1), pricing)
            rate_row = (((pricing.get("game_configs") or {}).get(game_type) or {}).get("time_based") or {}).get("players", {}).get(str(int(body.player_count or 1))) or {}
            initial_billing_segments = [{
                "id": str(uuid.uuid4()),
                "kind": "countup",
                "elapsed_seconds": 0,
                "started_at": iso(session_started_at),
                "status": "active",
                "rate_per_minute": float(rate_per_minute),
                "billing_unit": rate_row.get("billing_unit", "minute"),
                "display_rate": float(rate_row.get("per_hour" if rate_row.get("billing_unit") == "hour" else "per_minute", rate_per_minute * 60 if rate_row.get("billing_unit") == "hour" else rate_per_minute) or 0),
            }]
            effective_timer_seconds = 0
            duration = 0
            timer_mode = "countup"
            timer_started_at = iso(session_started_at)
        else:
            if game_type == "ps5" and ps5_auto_end_at:
                available_seconds = max(1, int((ps5_auto_end_at - timer_anchor_at).total_seconds()))
                effective_timer_seconds = min(effective_timer_seconds, available_seconds)
                effective_minutes = max(1, math.ceil(effective_timer_seconds / 60))
                segment = _new_fixed_segment(game_type, int(body.player_count or 1), effective_minutes, timer_anchor_at, pricing, "fixed_duration")
                segment["duration_seconds"] = effective_timer_seconds + adjusted_elapsed_seconds
                segment["duration_minutes"] = effective_minutes
                segment["played_seconds"] = adjusted_elapsed_seconds
                segment["amount"] = _fixed_block_price("ps5", int(body.player_count or 1), int(math.ceil(effective_timer_seconds / 1800) * 30), pricing)
                initial_billing_segments = [segment]
                duration = effective_minutes
            else:
                segment = _new_fixed_segment(
                    game_type,
                    int(body.player_count or 2),
                    duration,
                    timer_anchor_at,
                    pricing,
                    "fixed_duration",
                )
                segment["played_seconds"] = adjusted_elapsed_seconds
                initial_billing_segments = [segment]
            timer_mode = "countdown"
            timer_started_at = iso(timer_anchor_at)
        if selected_package:
            initial_billing_segments[0]["amount"] = float(selected_package.get("price", 0))
            initial_billing_segments[0]["package_id"] = selected_package["id"]
            initial_billing_segments[0]["label"] = selected_package.get("name", "Package")
    session_pin = f"{secrets.randbelow(9000) + 1000:04d}"
    session = {
        "id": str(uuid.uuid4()),
        "session_pin": session_pin,
        "pin_enabled": True,
        "table_id": table["id"],
        "table_number": table["table_number"],
        "customer_name": body.customer_name,
        "phone": body.phone,
        "notes": body.notes or "",
        "billing_type": body.billing_type,
        "pricing_mode": body.pricing_mode if body.billing_type == "normal" else ("package" if body.billing_type == "package" else "membership"),
        "membership_id": body.membership_id if body.billing_type == "membership" else None,
        "package_id": selected_package["id"] if selected_package else None,
        "package_name": selected_package.get("name") if selected_package else None,
        "package_snapshot": selected_package.copy() if selected_package else None,
        "package_sale_id": None,
        "ps5_booking_id": linked_booking["id"] if linked_booking else None,
        "membership_plan": membership.get("plan") if membership else None,
        "membership_player_count": int(body.player_count or 1) if membership else None,
        "membership_extra_player_charge": membership_player_charge,
        "membership_usage_cursor": iso(now_utc()) if membership else None,
        "start_time": iso(session_started_at),
        "end_time": None,
        "ps5_auto_end_at": iso(ps5_auto_end_at) if ps5_auto_end_at else None,
        "ps5_auto_end_booking_id": ps5_auto_end_booking_id,
        "ps5_auto_end_reason": "UPCOMING_RESERVATION" if ps5_auto_end_at else None,
        # Pause information
        "is_paused": False,
        "pause_started_at": None,
        "paused_seconds": 0,
        "pause_reason": None,
        "duration_minutes": duration if game_timer_enabled else 0,
        "rate_used": float(pricing["ps5"]["package_60"][str(int(body.player_count or 1))] if game_type == "ps5" and body.billing_type == "normal" else table.get("hourly_rate", 0)),
        "game_type": game_type,
        "game_timer_enabled": game_timer_enabled,
        "player_count": int(body.player_count or (1 if game_type == "ps5" else 2)) if game_type in ("snooker", "mini_snooker", "ps5") else None,
        "rd_selected": bool(body.rd_selected) if game_type in ("snooker", "mini_snooker") else False,
        "rd_amount": float(pricing["rd_price"]) if (game_type in ("snooker", "mini_snooker") and body.rd_selected) else 0.0,
        "pricing_snapshot": pricing,
        "happy_hour": happy_hour,
        "happy_hour_discount_amount": 0.0,
        "game_billing_segments": initial_billing_segments,
        "timer_mode": timer_mode if game_timer_enabled else None,
        "timer_remaining_seconds": effective_timer_seconds if game_timer_enabled else 0,
        "timer_started_at": timer_started_at if game_timer_enabled else None,
        "timer_expired_at": None,
        "table_amount": float(membership_player_charge) if membership else (float(selected_package.get("price", 0)) if selected_package else 0.0),
        "snacks": [],
        "snacks_amount": 0.0,
        "discount": 0.0,
        "tax_percent": 0.0,
        "tax_amount": 0.0,
        "grand_total": 0.0,
        "status": "active",
        "started_by": user["id"],
        "started_by_name": user.get("name", ""),
        "payment_method": None,
        "payment_notes": "",
    }
    # Atomically reserve the table so only one request can start it.
    claim = await db.tables.update_one(
        {
            "id": body.table_id,
            "status": "available"
        },
        {
            "$set": {"status": "starting"}
        }
    )

    if claim.modified_count == 0:
        raise HTTPException(
            status_code=409,
            detail="Table is no longer available. Please refresh."
        )
    try:
        await db.sessions.insert_one(session.copy())
        await _cache_qr_customer_pin(session["id"], session_pin)
    except Exception:
        await db.tables.update_one(
            {
                "id": table["id"],
                "status": "starting"
            },
            {
                "$set": {"status": "available"}
            }
        )
        raise   

    if linked_booking:
        booking_result = await db.ps5_bookings.update_one(
            {"id": linked_booking["id"], "status": "confirmed"},
            {
                "$set": {
                    "status": "started",
                    "started_at": iso(now_utc()),
                    "session_id": session["id"]
                }
            }
        )

        if booking_result.modified_count == 0:
            await db.sessions.delete_one({"id": session["id"]})

            await db.tables.update_one(
                {"id": table["id"], "status": "starting"},
                {"$set": {"status": "available"}}
            )

            raise HTTPException(
                status_code=409,
                detail="This booking was already started or changed. Please refresh."
            )
    table_result = await db.tables.update_one(
    {
        "id": table["id"],
        "status": "starting"
    },
    {
        "$set": {"status": "running"}
    }
)

    if table_result.modified_count == 0:
        await db.sessions.delete_one({"id": session["id"]})

        if linked_booking:
            await db.ps5_bookings.update_one(
                {
                    "id": linked_booking["id"],
                    "status": "started",
                    "session_id": session["id"]
                },
                {
                    "$set": {
                        "status": "confirmed",
                        "started_at": None,
                        "session_id": None
                    }
                }
            )

        raise HTTPException(
            status_code=409,
            detail="Table status changed while starting the session. Please refresh."
        )
    session.pop("_id", None)
    session["table"] = table
    return session

@api.post("/sessions/{session_id}/timer/continue")
async def continue_game_timer(session_id: str, user=Depends(require_permission("sessions_resume"))):
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not s or s.get("status") != "active" or not s.get("game_timer_enabled"):
        raise HTTPException(status_code=400, detail="Active game timer session not found")
    s = await _sync_game_timer(s, now_utc())
    if s.get("timer_mode") != "awaiting_decision":
        raise HTTPException(status_code=409, detail="The current timer has not expired")
    now = now_utc()
    segments = list(s.get("game_billing_segments", []))
    pricing = s.get("pricing_snapshot") or await _get_game_pricing()
    game_type = _game_type(s)
    player_count = int(s.get("player_count") or (1 if game_type == "ps5" else 2))
    continue_rate = _time_based_rate(game_type, player_count, pricing)
    rate_row = (((pricing.get("game_configs") or {}).get(game_type) or {}).get("time_based") or {}).get("players", {}).get(str(player_count)) or {}
    new_segment = {
        "id": str(uuid.uuid4()),
        "kind": "countup",
        "elapsed_seconds": 0,
        "started_at": iso(now),
        "status": "active",
        "rate_per_minute": float(continue_rate),
        "billing_unit": rate_row.get("billing_unit", "minute"),
        "display_rate": float(rate_row.get("per_hour" if rate_row.get("billing_unit") == "hour" else "per_minute", continue_rate * 60 if rate_row.get("billing_unit") == "hour" else continue_rate) or 0),
    }
    segments.append(new_segment)
    result = await db.sessions.update_one(
        {"id": session_id, "status": "active", "timer_mode": "awaiting_decision"},
        {
            "$push": {"game_billing_segments": new_segment},
            "$set": {"timer_mode": "countup", "timer_started_at": iso(now), "timer_remaining_seconds": 0, "timer_expired_at": None},
        },
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="Timer state changed. Refresh the session and try again.")
    return await _session_with_details(await db.sessions.find_one({"id": session_id}, {"_id": 0}))


@api.post("/sessions/{session_id}/timer/extend")
async def extend_game_timer(session_id: str, body: TimerExtend, user=Depends(require_permission("sessions_extend"))):
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not s or s.get("status") != "active" or not s.get("game_timer_enabled"):
        raise HTTPException(status_code=400, detail="Active game timer session not found")
    s = await _sync_game_timer(s, now_utc())
    if s.get("timer_mode") != "awaiting_decision":
        raise HTTPException(status_code=409, detail="The current timer has not expired")
    duration = int(body.duration_minutes)
    game_type = _game_type(s)
    pricing = s.get("pricing_snapshot") or await _get_game_pricing()
    extension_settings = await db.settings.find_one({"key": "timer_extension_games"}, {"_id": 0, "value": 1})
    enabled_extension_games = _normalize_timer_extension_games((extension_settings or {}).get("value"))
    # This setting controls whether the late-extension formula is applied.
    # It must never block the basic ability to extend a timer.
    apply_extension_formula = game_type in enabled_extension_games
    fixed_durations = (
        (((pricing.get("game_configs") or {}).get(game_type) or {})
        .get("fixed_duration", {}).get("durations") or [])
    )
    if duration not in {int(value) for value in fixed_durations}:
        raise HTTPException(status_code=400, detail="Choose a configured fixed-duration block for this game")
    now = now_utc()
    segments = list(s.get("game_billing_segments", []))
    extension_seconds = duration * 60

    # Only fixed-duration pricing gets late-extension deduction. The exact
    # scheduled expiry is stored by _sync_game_timer; use it rather than the
    # time the polling loop happened to notice expiry.
    session_pricing_mode = s.get("pricing_mode", "fixed_duration")
    elapsed_after_expiry = 0
    if session_pricing_mode == "fixed_duration" and apply_extension_formula:
        expired_at = s.get("timer_expired_at")
        if expired_at:
            expiry_time = datetime.fromisoformat(expired_at)
            if expiry_time.tzinfo is None:
                expiry_time = expiry_time.replace(tzinfo=timezone.utc)
            elapsed_after_expiry = max(0, int((now - expiry_time).total_seconds()))
        extension_seconds = max(0, extension_seconds - elapsed_after_expiry)

    if session_pricing_mode == "fixed_duration" and extension_seconds <= 0:
        # The entire requested block elapsed before staff entered the extension.
        # Record the consumed fixed block, but do not start a fresh countdown.
        segment = _new_fixed_segment(
            game_type,
            int(s.get("player_count") or (1 if game_type == "ps5" else 2)),
            duration,
            now,
            pricing,
            "fixed_duration",
        )
        segment["played_seconds"] = duration * 60
        segment["started_at"] = None
        segment["status"] = "completed"
        segments.append(segment)
    elif game_type == "ps5" and s.get("ps5_auto_end_at"):
        cutoff = _ps5_parse_datetime(s["ps5_auto_end_at"])
        remaining_to_cutoff = int((cutoff - now).total_seconds())
        if remaining_to_cutoff <= 0:
            raise HTTPException(status_code=409, detail="The next reservation start time has been reached. This session will end automatically.")
        extension_seconds = min(extension_seconds, remaining_to_cutoff)
        extension_minutes = max(1, math.ceil(extension_seconds / 60))
        segment = _new_fixed_segment(game_type, int(s.get("player_count") or 1), extension_minutes, now, pricing, "fixed_duration")
        segment["duration_seconds"] = extension_seconds
        segment["duration_minutes"] = extension_minutes
        segment["played_seconds"] = elapsed_after_expiry if session_pricing_mode == "fixed_duration" else 0
        segment["amount"] = _fixed_block_price(
            "ps5",
            int(s.get("player_count") or 1),
            int(math.ceil(extension_seconds / 1800) * 30),
            pricing,
        )
        segments.append(segment)
    else:
        segment = _new_fixed_segment(
            game_type,
            int(s.get("player_count") or 2),
            duration,
            now,
            pricing,
            "fixed_duration",
        )
        if session_pricing_mode == "fixed_duration":
            segment["played_seconds"] = min(duration * 60, elapsed_after_expiry)
            if extension_seconds <= 0:
                segment["started_at"] = None
                segment["status"] = "completed"
        segments.append(segment)
    # Append atomically so a simultaneous timer sync/alert request cannot replace
    # earlier completed billing blocks with only the newest extension.
    new_segment = segments[-1]
    result = await db.sessions.update_one(
        {"id": session_id, "status": "active", "timer_mode": "awaiting_decision"},
        {
            "$push": {"game_billing_segments": new_segment},
            "$set": {
                "timer_mode": "countdown" if extension_seconds > 0 else "awaiting_decision",
                "timer_remaining_seconds": extension_seconds,
                "timer_started_at": iso(now) if extension_seconds > 0 else None,
                "timer_expired_at": None if extension_seconds > 0 else iso(now),
            },
        },
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="Timer state changed. Refresh the session and try again.")
    return await _session_with_details(await db.sessions.find_one({"id": session_id}, {"_id": 0}))


@api.post("/sessions/{session_id}/player-count")
async def update_session_player_count(
    session_id: str,
    body: SessionPlayerCountUpdate,
    user=Depends(require_permission("sessions_start")),
):
    session = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not session or session.get("status") != "active":
        raise HTTPException(status_code=400, detail="Session is not active")

    game_type = _game_type(session)
    player_count = int(body.player_count)
    if game_type == "ps5":
        if not 1 <= player_count <= 4:
            raise HTTPException(status_code=400, detail="PS5 supports 1 to 4 players")
    elif game_type in ("snooker", "mini_snooker", "pool"):
        pricing = session.get("pricing_snapshot") or await _get_game_pricing()
        configured = set(str(key) for key in (((pricing.get("game_configs") or {}).get(game_type, {}).get("time_based") or {}).get("players") or {}))
        if str(player_count) not in configured:
            raise HTTPException(status_code=400, detail="Choose a player count configured for this game")
    else:
        raise HTTPException(status_code=400, detail="Player count cannot be changed for this session")

    updates = {"player_count": player_count}
    if session.get("billing_type") == "membership":
        if game_type != "ps5":
            raise HTTPException(status_code=400, detail="Membership player count can only be changed for PS5")
        updates["membership_player_count"] = player_count
        updates["membership_extra_player_charge"] = {1: 0, 2: 70, 3: 170, 4: 240}[player_count]
    elif session.get("game_timer_enabled"):
        pricing = session.get("pricing_snapshot") or await _get_game_pricing()
        now = now_utc()

        # A fixed timer block is priced using the player count in effect when
        # that block finishes (or when the session is ended early). Do not split
        # or prorate a block when players are added/removed. Reprice only the
        # currently running/paused block; completed blocks remain unchanged.
        session = await _sync_game_timer(session, now)
        segments = list(session.get("game_billing_segments") or [])
        if (
            session.get("timer_mode") == "countdown"
            and segments
            and segments[-1].get("kind") == "fixed"
        ):
            current = dict(segments[-1])
            block_seconds = int(
                current.get("duration_seconds")
                or int(current.get("duration_minutes") or 0) * 60
            )
            if block_seconds > 0:
                current["player_count"] = player_count
                current["amount"] = _fixed_block_price(
                    game_type,
                    player_count,
                    int(math.ceil(block_seconds / 60)),
                    pricing,
                )
                segments[-1] = current

        updates["game_billing_segments"] = segments
        if game_type == "ps5":
            updates["rate_used"] = float(_fixed_block_price("ps5", player_count, 60, pricing))

    result = await db.sessions.update_one(
        {"id": session_id, "status": "active"},
        {"$set": updates},
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="Session changed. Refresh and try again.")
    updated = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    return await _session_with_details(updated)


@api.post("/sessions/{session_id}/snacks")
async def add_snack_to_session(session_id: str, body: SnackOrderItem, user=Depends(require_permission("sessions_add_snacks"))):
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not s or s["status"] != "active":
        raise HTTPException(status_code=400, detail="Session is not active")
    snack = await db.snacks.find_one({"id": body.snack_id}, {"_id": 0})
    if not snack:
        raise HTTPException(status_code=404, detail="Snack not found")
    
    if body.quantity <= 0:
        raise HTTPException(status_code=400, detail="Quantity must be positive")
    stock = int(snack.get("stock_quantity", 0))

    if stock <= 0:
        raise HTTPException(
            status_code=400,
            detail="This item is out of stock"
        )

    if body.quantity > stock:
        raise HTTPException(
            status_code=400,
            detail=f"Only {stock} item(s) available"
        )
    item = {
        "snack_id": snack["id"],
        "name": snack["name"],
        "price": float(snack["price"]),
        "quantity": body.quantity,
        "subtotal": float(snack["price"]) * body.quantity,
        "added_at": iso(now_utc()),
    }
    snacks = s.get("snacks", [])

    # Merge with the existing snack anywhere in the cart
    existing = next(
        (snack_item for snack_item in snacks
         if snack_item["snack_id"] == item["snack_id"]),
        None
    )

    if existing:
        existing["quantity"] += item["quantity"]
        existing["subtotal"] = (
            existing["quantity"] * existing["price"]
        )
    else:
        snacks.append(item)
    snacks_amount = sum(i["subtotal"] for i in snacks)
    # Deduct stock atomically before updating the session.
    stock_result = await db.snacks.update_one(
        {
            "id": snack["id"],
            "stock_quantity": {"$gte": body.quantity}
        },
        {
            "$inc": {"stock_quantity": -body.quantity}
        }
    )

    if stock_result.modified_count == 0:
        raise HTTPException(
            status_code=409,
            detail="Insufficient stock. Please refresh and try again."
        )

    # Update the session only after stock deduction succeeds.
    try:
        session_result = await db.sessions.update_one(
            {
                "id": session_id,
                "status": "active"
            },
            {
                "$set": {
                    "snacks": snacks,
                    "snacks_amount": snacks_amount
                }
            }
        )

        if session_result.modified_count == 0:
            raise HTTPException(
                status_code=409,
                detail="Session is no longer active. Please refresh."
            )

    except Exception:
        # Restore stock if the session update fails.
        await db.snacks.update_one(
            {"id": snack["id"]},
            {"$inc": {"stock_quantity": body.quantity}}
        )
        raise
    s["snacks_total"] = snacks_amount

    return s

@api.delete("/sessions/{session_id}/snacks/{index}")
async def remove_snack_from_session(
    session_id: str,
    index: int,
    user=Depends(require_permission("sessions_remove_snacks"))
):
    s = await db.sessions.find_one(
        {"id": session_id, "status": "active"},
        {"_id": 0}
    )

    if not s:
        raise HTTPException(
            status_code=400,
            detail="Session is not active"
        )

    snacks = s.get("snacks", [])

    if index < 0 or index >= len(snacks):
        raise HTTPException(
            status_code=404,
            detail="Item not found"
        )

    item = snacks[index]
    snack_id = item["snack_id"]

    # Remove one unit from the session cart.
    if item["quantity"] > 1:
        item["quantity"] -= 1
        item["subtotal"] = item["quantity"] * item["price"]
    else:
        snacks.pop(index)

    snacks_amount = round(
        sum(float(i.get("subtotal", 0)) for i in snacks),
        2
    )

    # Save the session first, only if it is still active
    result = await db.sessions.update_one(
        {
            "id": session_id,
            "status": "active"
        },
        {
            "$set": {
                "snacks": snacks,
                "snacks_amount": snacks_amount
            }
        }
    )

    if result.modified_count == 0:
        raise HTTPException(
            status_code=409,
            detail="Session changed. Please refresh and try again."
        )

    # Restore exactly one unit after successful session update.
    await db.snacks.update_one(
        {"id": snack_id},
        {"$inc": {"stock_quantity": 1}}
    )

    updated_session = await db.sessions.find_one(
        {"id": session_id},
        {"_id": 0}
    )

    await _session_with_details(updated_session)
    return updated_session

@api.post("/sessions/{session_id}/pause")
async def pause_session(
    session_id: str,
    reason: str = "MANUAL",
    user=Depends(require_permission("sessions_pause")),
):
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})

    if not s:
        raise HTTPException(status_code=404, detail="Session not found")

    if s.get("game_timer_enabled"):
        s = await _sync_game_timer(s, now_utc())

    if s["status"] != "active":
        raise HTTPException(status_code=400, detail="Session is not active")

    if s.get("is_paused"):
        raise HTTPException(
            status_code=400,
            detail="Session is already paused"
            )

    if reason not in ["MANUAL", "BILLING"]:
        raise HTTPException(
            status_code=400,
            detail="Invalid pause reason"
    )

    if s.get("billing_type") == "membership":
        s = await _settle_membership_usage(s, now_utc())
        if s.get("membership_exhausted"):
            raise HTTPException(status_code=409, detail="Membership daily allowance exhausted")

    pause_now = now_utc()
    timer_updates = _pause_game_timer(s, pause_now) if s.get("game_timer_enabled") else {}
    await db.sessions.update_one(
        {"id": session_id},
        {
            "$set": {
                "is_paused": True,
                "pause_started_at": iso(pause_now),
                "pause_reason": reason,
                **timer_updates,
            }
        },
    )

    s.update(timer_updates)
    s["is_paused"] = True
    s["pause_started_at"] = iso(pause_now)
    s["pause_reason"] = reason
    s["table"] = await db.tables.find_one(
        {"id": s["table_id"]},
        {"_id": 0}
    )

    return s

@api.post("/sessions/{session_id}/resume")
async def resume_session(
    session_id: str,
    user=Depends(require_permission("sessions_resume")),
):
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})

    if not s:
        raise HTTPException(status_code=404, detail="Session not found")

    if s["status"] != "active":
        raise HTTPException(status_code=400, detail="Session is not active")

    if not s.get("is_paused"):
        raise HTTPException(status_code=400, detail="Session is not paused")
    if s.get("membership_exhausted"):
        raise HTTPException(status_code=409, detail="Membership allowance is exhausted. End this session or continue with normal billing.")
    if s.get("billing_type") == "membership":
        membership = await db.memberships.find_one({"id": s.get("membership_id")}, {"_id": 0})
        if not membership:
            raise HTTPException(status_code=409, detail="Membership record not found")
            
        state = await _membership_status(membership)
        if state["is_expired"] or state["remaining_seconds_today"] <= 0:
            raise HTTPException(status_code=409, detail="Membership has no remaining time today")

    pause_started_at = datetime.fromisoformat(s["pause_started_at"])
    paused_seconds = s.get("paused_seconds", 0)

    paused_seconds += (now_utc() - pause_started_at).total_seconds()

    resume_now = now_utc()
    timer_updates = _resume_game_timer(s, resume_now) if s.get("game_timer_enabled") else {}
    await db.sessions.update_one(
        {"id": session_id},
        {
            "$set": {
                "is_paused": False,
                "pause_started_at": None,
                "paused_seconds": paused_seconds,
                "pause_reason": None,
                **timer_updates,
                **({"membership_usage_cursor": iso(resume_now)} if s.get("billing_type") == "membership" else {}),
            }
        },
    )

    s["is_paused"] = False
    s["pause_started_at"] = None
    s["paused_seconds"] = paused_seconds
    s["pause_reason"] = None
    s.update(timer_updates)
    s["table"] = await db.tables.find_one(
        {"id": s["table_id"]},
        {"_id": 0}
    )

    return s

@api.post("/sessions/{session_id}/finalize-preview")
async def finalize_preview(session_id: str, user=Depends(require_permission("sessions_end"))):
    """Build a fresh, session-level billing snapshot without persisting a freeze."""
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not s or s["status"] != "active":
        raise HTTPException(status_code=400, detail="Session is not active")

    now = now_utc()
    if s.get("game_timer_enabled"):
        s = await _sync_game_timer(s, now)
    if s.get("billing_type") == "membership" and not s.get("is_paused"):
        s = await _settle_membership_usage(s, now)

    end = now
    start = datetime.fromisoformat(s["start_time"])
    paused_seconds = float(s.get("paused_seconds", 0) or 0)
    if s.get("is_paused") and s.get("pause_started_at"):
        paused_seconds += max(
            0,
            (end - datetime.fromisoformat(s["pause_started_at"])).total_seconds(),
        )

    duration_seconds = max(0, (end - start).total_seconds() - paused_seconds)
    duration_minutes = int(duration_seconds / 60)
    rate = float(s.get("rate_used", 0))

    timer_summary = None
    if s.get("game_timer_enabled"):
        timer_summary = _game_timer_segment_summary(s, end)
        duration_seconds = timer_summary["duration_seconds"]
        duration_minutes = timer_summary["duration_minutes"]
        table_amount = timer_summary["table_amount"]
    elif s.get("billing_type") == "membership":
        table_amount = float(s.get("membership_extra_player_charge", 0))
    else:
        table_amount = round((duration_seconds / 3600.0) * rate, 2)

    snacks_amount = round(
        sum(
            float(item.get("subtotal", float(item.get("price", 0)) * int(item.get("quantity", 0))))
            for item in s.get("snacks", [])
        ),
        2,
    )
    rd_amount = (
        round(float(s.get("rd_amount") or 0), 2)
        if s.get("rd_selected") and _game_type(s) in ("snooker", "mini_snooker")
        else 0.0
    )
    rd_additional = 0.0 if s.get("game_timer_enabled") else rd_amount
    happy_hour_discount = _happy_hour_table_adjustment(s, table_amount, rd_amount)
    net_table_amount = round(max(0.0, table_amount - happy_hour_discount), 2)
    package_snapshot = s.get("package_snapshot") or {}
    if s.get("package_id") or s.get("package_sale_id"):
        net_table_amount = round(float(package_snapshot.get("price", 0) or 0), 2)
        happy_hour_discount = 0.0
    grand_total_exact = round(net_table_amount + rd_additional + snacks_amount, 2)
    grand_total = int(round(grand_total_exact))

    await _session_with_details(s)
    return {
        **s,
        "freeze_snapshot": {
            "end_time": iso(end),
            "duration_seconds": int(duration_seconds),
            "duration_minutes": duration_minutes,
            "table_amount": table_amount,
            "happy_hour_discount_amount": happy_hour_discount,
            "net_table_amount": net_table_amount,
            "rd_amount": rd_amount,
            "snacks_amount": snacks_amount,
            "grand_total_exact": grand_total_exact,
            "grand_total": grand_total,
            "billing_segments": (timer_summary or {}).get("segments", []),
        },
    }

@api.post("/sessions/{session_id}/end")
async def end_session(session_id: str, body: SessionEnd, user=Depends(require_permission("sessions_end"))):
    # Temporary diagnostics: measure each awaited stage without changing business logic.
    _end_timing_started = time.perf_counter()
    _end_timing_last = _end_timing_started
    def _log_end_stage(stage: str):
        nonlocal _end_timing_last
        _end_timing_now = time.perf_counter()
        logger.info(
            "SESSION_END_TIMING session_id=%s stage=%s stage_ms=%.2f total_ms=%.2f",
            session_id,
            stage,
            (_end_timing_now - _end_timing_last) * 1000,
            (_end_timing_now - _end_timing_started) * 1000,
        )
        _end_timing_last = _end_timing_now
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    _log_end_stage("load_session")
    if not s or s["status"] != "active":
        raise HTTPException(status_code=400, detail="Session is not active")
    automatic_end = bool(body.automatic_end and s.get("game_type") == "ps5" and s.get("ps5_auto_end_at"))
    end = _ps5_parse_datetime(s["ps5_auto_end_at"]) if automatic_end else now_utc()
    if automatic_end and end > now_utc():
        raise HTTPException(status_code=409, detail="PS5 reservation cutoff has not been reached yet")
    if s.get("game_timer_enabled"):
        s = await _sync_game_timer(s, end)
    if s.get("billing_type") == "membership" and not s.get("is_paused"):
        s = await _settle_membership_usage(s, end)
    _log_end_stage("timer_and_membership_settlement")

    # Use the exact reservation cutoff timestamp even if the worker wakes late.
    start_dt = datetime.fromisoformat(s["start_time"])

    paused_seconds = float(s.get("paused_seconds", 0))

    if s.get("is_paused") and s.get("pause_started_at"):
        pause_started = datetime.fromisoformat(
            s["pause_started_at"]
        )
        paused_seconds += max(
            0,
            (end - pause_started).total_seconds()
        )

    duration_seconds = max(
        0,
        (end - start_dt).total_seconds() - paused_seconds
    )

    duration_minutes = int(duration_seconds / 60)
    rate = float(s.get("rate_used", 0))

    # Calculate table amount using the same billing logic as finalize-preview.
    timer_summary = None
    if s.get("game_timer_enabled"):
        timer_summary = _game_timer_segment_summary(s, end)
        duration_seconds = timer_summary["duration_seconds"]
        duration_minutes = timer_summary["duration_minutes"]
        table_amount = timer_summary["table_amount"]

    elif s.get("billing_type") == "membership":
        table_amount = float(s.get("membership_extra_player_charge", 0))

    else:
        table_amount = round(
            (duration_seconds / 3600.0) * rate, 2
        )

    payment_method = "credit" if automatic_end else (body.payment_method or "cash").lower()
    if payment_method not in PAYMENT_METHODS:
        raise HTTPException(status_code=400, detail=f"Invalid payment_method. Allowed: {', '.join(PAYMENT_METHODS)}")
    # Use freeze_snapshot from the modal if provided; otherwise compute fresh from now.

    snacks_amount = round(
    sum(
        float(item.get("subtotal", float(item.get("price", 0)) * int(item.get("quantity", 0))))
        for item in s.get("snacks", [])
    ),
    2,
    )
    
    rd_amount = (
        round(float(s.get("rd_amount") or 0), 2)
        if s.get("rd_selected") and _game_type(s) in ("snooker", "mini_snooker")
        else 0.0
    )

    rd_additional = 0.0 if s.get("game_timer_enabled") else rd_amount

    happy_hour_discount = _happy_hour_table_adjustment(s, table_amount, rd_amount)
    net_table_amount = round(max(0.0, table_amount - happy_hour_discount), 2)
    gross_subtotal = net_table_amount + rd_additional + snacks_amount

    discount = float(body.discount or 0)
    tax_percent = float(body.tax_percent or 0)

    # Validate discount
    if not 0 <= discount <= gross_subtotal:
        raise HTTPException(
            status_code=400,
            detail="Invalid discount amount"
        )

    # Validate tax
    if not 0 <= tax_percent <= 100:
        raise HTTPException(
            status_code=400,
            detail="Invalid tax percentage"
        )

    subtotal = gross_subtotal - discount

    tax_amount = round(
        subtotal * tax_percent / 100,
        2
    )

    grand_total_exact = round(subtotal + tax_amount, 2)
    grand_total = int(round(grand_total_exact))  # nearest whole rupee — frozen
    invoice_no = await _next_session_invoice_number()
    _log_end_stage("billing_and_invoice_number")

    # Auto-ended sessions are invoiced as credit/outstanding, never as collected cash.
    split_payments = []
    if automatic_end:
        split_payments = [{"method": "credit", "amount": grand_total}] if grand_total > 0 else []
    elif body.payments:
        for p in body.payments:
            m = (p.get("method") or "").lower()
            amt = float(p.get("amount") or 0)
            if m not in PAYMENT_METHODS:
                raise HTTPException(status_code=400, detail=f"Invalid payment method '{m}'")
            if amt > 0:
                split_payments.append({"method": m, "amount": round(amt, 2)})
    if not split_payments and not automatic_end:
        split_payments = [{"method": payment_method, "amount": grand_total}]
    total_paid = round(sum(p["amount"] for p in split_payments), 2)
    if not automatic_end and abs(total_paid - grand_total) > 0.5:
        raise HTTPException(status_code=400, detail=f"Payments ({total_paid}) don't match total ({grand_total})")
    primary_method = "credit" if automatic_end else (split_payments[0]["method"] if len(split_payments) == 1 else "split")

    update = {
        "end_time": iso(end),
        "duration_minutes": duration_minutes,
        "duration_seconds": int(duration_seconds),
        "table_amount": table_amount,
        "happy_hour_discount_amount": happy_hour_discount,
        "net_table_amount": net_table_amount,
        "billed_timer_segments": (timer_summary or {}).get("segments", []),
        "rd_amount": rd_amount,
        "discount": discount,
        "tax_percent": tax_percent,
        "tax_amount": tax_amount,
        "grand_total": grand_total,
        "grand_total_exact": grand_total_exact,
        "status": "completed",
        "rd_selected": bool(s.get("rd_selected")),
        "invoice_no": invoice_no,
        "ended_at": iso(end),
        "payment_method": primary_method,
        "payments": split_payments,
        "payment_notes": ("Automatically ended at the next PS5 reservation start time. Payment pending as credit." if automatic_end else (body.payment_notes or "")),
        "automatic_end_reason": "UPCOMING_RESERVATION" if automatic_end else None,
        "ended_by": user["id"],
        "ended_by_name": user.get("name", ""),
    }
    payment_docs = [
    {
        "id": str(uuid.uuid4()),
        "session_id": session_id,
        "invoice_no": invoice_no,
        "amount": p["amount"],
        "method": p["method"],
        "notes": body.payment_notes or "",
        "table_number": s["table_number"],
        "customer_name": s.get("customer_name") or "",
        "created_at": iso(end),
    }
    for p in split_payments
    ]

    if s.get("package_sale_id"):
        package_filter = {"id": s["package_sale_id"], "status": "active"}
        package_update = {"$inc": {"usage_count": 1}, "$set": {"last_used_at": iso(end)}}
        if (s.get("package_snapshot") or {}).get("package_type") == "prepaid_play":
            package_filter["credits_remaining"] = {"$gt": 0}
            package_update["$inc"]["credits_remaining"] = -1
        package_result = await db.package_sales.update_one(package_filter, package_update)
        if package_result.modified_count == 0:
            raise HTTPException(status_code=409, detail="Package balance changed or expired. Please review this bill before closing the session.")
        await invalidate_app_cache("catalogue", "package_sales")
    _log_end_stage("package_update")

    await asyncio.gather(
        db.sessions.update_one(
            {"id": session_id},
            {"$set": update}
        ),
        db.tables.update_one(
            {"id": s["table_id"]},
            {"$set": {"status": "available"}}
        ),
        *[
            db.payments.insert_one(payment)
            for payment in payment_docs
        ],
    )
    _log_end_stage("session_table_and_payment_writes")
    await invalidate_app_cache_namespace("financial_reports")
    _log_end_stage("financial_cache_invalidation")
    await _clear_qr_customer_pin(session_id)
    _log_end_stage("qr_pin_cleanup")
    if s.get("ps5_booking_id"):
        await db.ps5_bookings.update_one(
            {"id": s["ps5_booking_id"], "status": "started"},
            {"$set": {"status": "completed", "completed_at": iso(end)}}
        )
    _log_end_stage("ps5_booking_update")
    s = await db.sessions.find_one(
        {"id": session_id},
        {"_id": 0}
    )
    _log_end_stage("reload_completed_session")
    await _session_with_details(s)
    _log_end_stage("session_details_enrichment")
    logger.info("SESSION_END_TIMING session_id=%s stage=complete total_ms=%.2f", session_id, (time.perf_counter() - _end_timing_started) * 1000)
    return s

# ---- Digital Khata / Customer Credit Management ----
class CustomerCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    mobile: str = Field(min_length=10, max_length=10, pattern=r"^[6-9][0-9]{9}$")
    initial_amount: float = Field(default=0, ge=0, le=100000000)
    initial_type: Literal["advance", "outstanding"] = "advance"
    initial_method: Literal["cash", "upi", "card", "bank"] = "cash"

class CustomerUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    mobile: Optional[str] = Field(default=None, max_length=20)
    status: Optional[Literal["active", "inactive"]] = None

class CustomerPaymentCreate(BaseModel):
    amount: float = Field(gt=0)
    method: Literal["cash", "upi", "card", "bank"] = "cash"
    notes: Optional[str] = ""
    idempotency_key: str = Field(min_length=8, max_length=100)

class EndSessionToCredit(BaseModel):
    customer_id: str
    discount: float = Field(default=0, ge=0)
    tax_percent: float = Field(default=0, ge=0, le=100)
    payment_received: float = Field(default=0, ge=0)
    payment_method: Literal["cash", "upi", "card", "bank"] = "cash"
    payment_notes: Optional[str] = ""
    freeze_snapshot: Optional[FreezeSnapshot] = None
    idempotency_key: str = Field(min_length=8, max_length=100)


def _money_to_paise(value) -> int:
    return int(round(float(value or 0) * 100))


def _paise_to_money(value) -> float:
    return round(int(value or 0) / 100, 2)


def _khata_ref(prefix="KHT"):
    return f"{prefix}-{local_now().strftime('%Y%m%d')}-{uuid.uuid4().hex[:8].upper()}"


async def _khata_customer_or_404(customer_id, mongo_session=None):
    customer = await db.customers.find_one({"id": customer_id}, {"_id": 0}, session=mongo_session)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    return customer


async def _khata_refresh_account(customer_id, mongo_session=None, persist=True):
    invoices = db.customer_credit_invoices.find({"customer_id": customer_id}, {"_id": 0}, session=mongo_session)
    outstanding_paise = 0
    lifetime_credit_paise = 0
    invoice_count = 0
    async for invoice in invoices:
        outstanding_paise += int(invoice.get("remaining_paise", invoice.get("amount_paise", 0)) or 0)
        lifetime_credit_paise += max(0, int(invoice.get("amount_paise", 0) or 0) - int(invoice.get("reversed_paise", 0) or 0))
        invoice_count += 1

    ledger = db.customer_ledger.find({"customer_id": customer_id}, {"_id": 0}, session=mongo_session)
    advance_created = 0
    advance_applied = 0
    lifetime_payments = 0
    last_payment_at = None
    last_transaction_at = None
    async for entry in ledger:
        kind = entry.get("type")
        if kind == "advance_created":
            advance_created += int(entry.get("amount_paise", 0) or 0)
        elif kind == "advance_applied":
            advance_applied += int(entry.get("amount_paise", 0) or 0)
        elif kind == "payment_received":
            lifetime_payments += int(entry.get("amount_paise", 0) or 0)
            if not last_payment_at or entry.get("created_at", "") > last_payment_at:
                last_payment_at = entry.get("created_at")
        if not last_transaction_at or entry.get("created_at", "") > last_transaction_at:
            last_transaction_at = entry.get("created_at")

    advance_paise = max(0, advance_created - advance_applied)
    update = {
        "outstanding_paise": max(0, outstanding_paise),
        "advance_paise": advance_paise,
        "lifetime_credit_paise": lifetime_credit_paise,
        "lifetime_payments_paise": lifetime_payments,
        "last_payment_at": last_payment_at,
        "last_transaction_at": last_transaction_at,
        "updated_at": iso(now_utc()),
    }
    # GET endpoints can calculate a fresh summary without writing to MongoDB.
    # Mutation flows keep the default persist=True behaviour.
    if persist:
        await db.customers.update_one({"id": customer_id}, {"$set": update}, session=mongo_session)
    return update


async def _khata_apply_advance_to_invoice(customer_id, invoice_id, amount_paise, user,
                                          mongo_session, food_order_id=None, session_id=None,
                                          table_number="Food Only", game_type="food_only", created_at=None):
    """Apply an existing customer advance against a newly created credit invoice."""
    amount_paise = max(0, int(amount_paise or 0))
    if amount_paise <= 0:
        return 0

    account = await _khata_refresh_account(customer_id, mongo_session)
    advance_available = int(account.get("advance_paise", 0) or 0)
    applied_paise = min(advance_available, amount_paise)
    if applied_paise <= 0:
        return 0

    invoice = await db.customer_credit_invoices.find_one(
        {"id": invoice_id, "customer_id": customer_id},
        {"_id": 0, "remaining_paise": 1},
        session=mongo_session,
    )
    if not invoice:
        raise HTTPException(status_code=404, detail="Credit invoice not found")

    current_remaining = int(invoice.get("remaining_paise", 0) or 0)
    applied_paise = min(applied_paise, current_remaining)
    if applied_paise <= 0:
        return 0

    new_remaining = current_remaining - applied_paise
    result = await db.customer_credit_invoices.update_one(
        {"id": invoice_id, "customer_id": customer_id, "remaining_paise": current_remaining},
        {"$set": {
            "remaining_paise": new_remaining,
            "status": "settled" if new_remaining == 0 else "partial",
        }},
        session=mongo_session,
    )
    if result.modified_count == 0:
        raise HTTPException(status_code=409, detail="Credit invoice changed while applying advance")

    await db.customer_ledger.insert_one({
        "id": str(uuid.uuid4()),
        "transaction_id": _khata_ref("ADVUSE"),
        "customer_id": customer_id,
        "type": "advance_applied",
        "amount_paise": applied_paise,
        "invoice_id": invoice_id,
        "food_order_id": food_order_id,
        "session_id": session_id,
        "table_number": table_number,
        "game_type": game_type,
        "sequence": 2,
        "created_at": iso(created_at or now_utc()),
        "created_by": user.get("id"),
        "created_by_name": user.get("name", ""),
    }, session=mongo_session)
    return applied_paise


async def _khata_apply_payment(customer_id, amount_paise, method, notes, user, mongo_session,
                               current_invoice_id=None, idempotency_key=None, created_at=None, session_id=None, sequence=1):
    """Allocate payment to today's invoice first, then oldest debt; excess is advance."""
    amount_paise = int(amount_paise)
    remaining = amount_paise
    allocations = []
    before_rows = await db.customer_credit_invoices.find(
        {"customer_id": customer_id, "remaining_paise": {"$gt": 0}},
        {"_id": 0, "remaining_paise": 1}, session=mongo_session,
    ).to_list(10000)
    outstanding_before_paise = sum(int(row.get("remaining_paise", 0) or 0) for row in before_rows)
    query = {"customer_id": customer_id, "remaining_paise": {"$gt": 0}}
    invoices = []
    cursor = db.customer_credit_invoices.find(query, {"_id": 0}, session=mongo_session).sort("created_at", 1)
    async for invoice in cursor:
        invoices.append(invoice)
    if current_invoice_id:
        invoices.sort(key=lambda item: (0 if item.get("id") == current_invoice_id else 1, item.get("created_at", "")))

    for invoice in invoices:
        if remaining <= 0:
            break
        due = int(invoice.get("remaining_paise", 0) or 0)
        allocated = min(due, remaining)
        if allocated <= 0:
            continue
        new_due = due - allocated
        await db.customer_credit_invoices.update_one(
            {"id": invoice["id"], "remaining_paise": due},
            {"$set": {"remaining_paise": new_due, "status": "settled" if new_due == 0 else "partial"}},
            session=mongo_session,
        )
        allocations.append({"invoice_id": invoice["id"], "credit_reference": invoice.get("credit_reference"), "amount_paise": allocated})
        remaining -= allocated

    now_iso = iso(created_at or now_utc())
    payment_id = str(uuid.uuid4())
    payment_entry = {
        "id": payment_id,
        "transaction_id": _khata_ref("PAY"),
        "customer_id": customer_id,
        "type": "payment_received",
        "amount_paise": amount_paise,
        "outstanding_before_paise": outstanding_before_paise,
        "method": method,
        "notes": notes or "",
        "allocations": allocations,
        # Keep the full amount in payment_received. These fields only explain
        # how that same payment was allocated; advance is not another payment.
        "applied_paise": amount_paise - remaining,
        "advance_created_paise": remaining,
        "idempotency_key": idempotency_key,
        "session_id": session_id,
        "sequence": sequence,
        "created_at": now_iso,
        "created_by": user.get("id"),
        "created_by_name": user.get("name", ""),
    }
    await db.customer_ledger.insert_one(payment_entry, session=mongo_session)
    # PyMongo/Motor adds the inserted MongoDB _id to the same dict.
    # Remove it before returning this object through FastAPI JSON serialization.
    payment_entry.pop("_id", None)
    customer_doc = await db.customers.find_one({"id": customer_id}, {"_id": 0, "name": 1}, session=mongo_session)
    await db.payments.insert_one({
        "id": payment_id,
        "source_type": "customer_credit_payment",
        "source_id": payment_id,
        "customer_credit_transaction_id": payment_entry["transaction_id"],
        "session_id": session_id,
        "invoice_no": payment_entry["transaction_id"],
        "amount": _paise_to_money(amount_paise),
        "method": method,
        "notes": notes or "",
        "table_number": "Customer Khata",
        "customer_name": (customer_doc or {}).get("name", ""),
        "created_at": now_iso,
    }, session=mongo_session)
    if remaining > 0:
        await db.customer_ledger.insert_one({
            "id": str(uuid.uuid4()),
            "transaction_id": _khata_ref("ADV"),
            "customer_id": customer_id,
            "type": "advance_created",
            "amount_paise": remaining,
            "payment_id": payment_id,
            "method": method,
            "created_at": now_iso,
            "sequence": sequence + 1,
            "created_by": user.get("id"),
            "created_by_name": user.get("name", ""),
        }, session=mongo_session)
    return payment_entry


@api.get("/credit/overview")
async def khata_overview(user=Depends(require_permission("view_credit"))):
    cached = await get_app_cache("credit", "overview")
    if cached is not None:
        return cached
    customers = db.customers.find({"status": {"$ne": "deleted"}}, {"_id": 0})
    total_outstanding = total_advance = outstanding_customers = 0
    async for customer in customers:
        total_outstanding += int(customer.get("outstanding_paise", 0) or 0)
        total_advance += int(customer.get("advance_paise", 0) or 0)
        if int(customer.get("outstanding_paise", 0) or 0) > 0:
            outstanding_customers += 1

    today_start, tomorrow_start = local_day_range()
    today_start_iso, tomorrow_start_iso = iso(today_start), iso(tomorrow_start)
    today_credit = await db.customer_ledger.aggregate([
        {"$match": {"type": "credit_add", "created_at": {"$gte": today_start_iso, "$lt": tomorrow_start_iso}}},
        {"$group": {"_id": None, "total": {"$sum": "$amount_paise"}}},
    ]).to_list(1)
    today_payments = await db.customer_ledger.aggregate([
        {"$match": {"type": "payment_received", "created_at": {"$gte": today_start_iso, "$lt": tomorrow_start_iso}}},
        {"$group": {"_id": None, "total": {"$sum": "$amount_paise"}}},
    ]).to_list(1)
    month_start_local = local_now().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month_start = iso(month_start_local.astimezone(timezone.utc))
    month_credit = await db.customer_ledger.aggregate([
        {"$match": {"type": "credit_add", "created_at": {"$gte": month_start}}},
        {"$group": {"_id": None, "total": {"$sum": "$amount_paise"}}},
    ]).to_list(1)
    month_payments = await db.customer_ledger.aggregate([
        {"$match": {"type": "payment_received", "created_at": {"$gte": month_start}}},
        {"$group": {"_id": None, "total": {"$sum": "$amount_paise"}}},
    ]).to_list(1)
    # Show a payment once in the overview. Advance created/applied entries are
    # allocation details of that payment, not additional money received.
    recent = await db.customer_ledger.find(
        {"type": {"$nin": ["advance_created", "advance_applied"]}},
        {"_id": 0},
    ).sort("created_at", -1).limit(8).to_list(8)
    customer_ids = list({entry.get("customer_id") for entry in recent if entry.get("customer_id")})
    customer_docs = await db.customers.find({"id": {"$in": customer_ids}}, {"_id": 0, "id": 1, "name": 1, "mobile": 1}).to_list(len(customer_ids)) if customer_ids else []
    customer_map = {c["id"]: c for c in customer_docs}
    for entry in recent:
        entry["customer"] = customer_map.get(entry.get("customer_id"), {})
        entry["amount"] = _paise_to_money(entry.get("amount_paise", 0))
        if entry.get("type") == "payment_received":
            advance_added_paise = int(entry.get("advance_created_paise", 0) or 0)
            applied_paise = int(entry.get("applied_paise", int(entry.get("amount_paise", 0) or 0) - advance_added_paise) or 0)
            entry["applied_amount"] = _paise_to_money(applied_paise)
            entry["advance_added"] = _paise_to_money(advance_added_paise)
    payload = {
        # The overview's Total Outstanding is the net receivable after
        # offsetting unused customer advances. Keep gross debt separately
        # available for reconciliation and customer-level account views.
        "total_outstanding": _paise_to_money(total_outstanding - total_advance),
        "gross_outstanding": _paise_to_money(total_outstanding),
        "total_advance": _paise_to_money(total_advance),
        "net_outstanding": _paise_to_money(total_outstanding - total_advance),
        "outstanding_customers": outstanding_customers,
        "customer_count": await db.customers.count_documents({"status": {"$ne": "deleted"}}),
        "credit_added_today": _paise_to_money((today_credit[0] if today_credit else {}).get("total", 0)),
        "payments_received_today": _paise_to_money((today_payments[0] if today_payments else {}).get("total", 0)),
        "credit_added_month": _paise_to_money((month_credit[0] if month_credit else {}).get("total", 0)),
        "payments_received_month": _paise_to_money((month_payments[0] if month_payments else {}).get("total", 0)),
        "recent_transactions": recent,
    }
    await set_app_cache("credit", payload, 60, "overview")
    return payload


@api.get("/credit/customers")
async def khata_list_customers(search: str = Query(default="", max_length=100), limit: int = Query(default=100, ge=1, le=250), skip: int = Query(default=0, ge=0), user=Depends(require_permission("view_credit"))):
    cache_name = _credit_cache_name("customers", search.strip().lower(), limit, skip)
    cached = await get_app_cache("credit", cache_name)
    if cached is not None:
        return cached
    query = {"status": {"$ne": "deleted"}}
    if search.strip():
        import re
        escaped = re.escape(search.strip())
        query["$or"] = [{"name": {"$regex": escaped, "$options": "i"}}, {"mobile": {"$regex": escaped, "$options": "i"}}, {"customer_code": {"$regex": escaped, "$options": "i"}}]
    rows = await db.customers.find(query, {"_id": 0}).sort("name", 1).skip(skip).limit(limit).to_list(limit)
    for row in rows:
        row["outstanding"] = _paise_to_money(row.get("outstanding_paise", 0))
        row["advance"] = _paise_to_money(row.get("advance_paise", 0))
        row["lifetime_credit"] = _paise_to_money(row.get("lifetime_credit_paise", 0))
        row["lifetime_payments"] = _paise_to_money(row.get("lifetime_payments_paise", 0))
    await set_app_cache("credit", rows, 60, cache_name)
    return rows


@api.post("/credit/customers")
async def khata_create_customer(body: CustomerCreate, user=Depends(require_permission("credit_create_customer"))):
    name = body.name.strip()
    mobile = (body.mobile or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Customer name is required")
    if not re.fullmatch(r"[6-9][0-9]{9}", mobile):
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit mobile number")
    initial_paise = _money_to_paise(body.initial_amount)
    if initial_paise < 0:
        raise HTTPException(status_code=400, detail="Opening balance cannot be negative")

    # Customer-facing ID is C followed by exactly five random digits.
    customer_code = None
    for _ in range(20):
        candidate = f"C{secrets.randbelow(90000) + 10000}"
        if not await db.customers.find_one({"customer_code": candidate}, {"_id": 1}):
            customer_code = candidate
            break
    if not customer_code:
        raise HTTPException(status_code=503, detail="Could not generate a unique customer ID. Please retry.")

    customer = {
        "id": str(uuid.uuid4()),
        "customer_code": customer_code,
        "name": name,
        "mobile": mobile,
        "status": "active",
        "created_at": iso(now_utc()),
        "created_by": user.get("id"),
        "outstanding_paise": 0,
        "advance_paise": 0,
        "lifetime_credit_paise": 0,
        "lifetime_payments_paise": 0,
        "last_payment_at": None,
        "last_transaction_at": None,
    }
    async with await client.start_session() as mongo_session:
        async with mongo_session.start_transaction():
            await db.customers.insert_one(customer, session=mongo_session)
            if initial_paise > 0 and body.initial_type == "advance":
                opening_payment = await _khata_apply_payment(
                    customer["id"], initial_paise, body.initial_method,
                    "Opening advance received while creating customer account",
                    user, mongo_session,
                    idempotency_key=f"opening-{customer['id']}",
                )
                summary = await _khata_refresh_account(customer["id"], mongo_session)
                await db.customer_ledger.update_one(
                    {"id": opening_payment["id"]},
                    {"$set": {
                        "outstanding_after_paise": summary["outstanding_paise"],
                        "advance_after_paise": summary["advance_paise"],
                        "is_opening_payment": True,
                    }},
                    session=mongo_session,
                )
                customer.update(summary)
                customer["opening_payment_transaction_id"] = opening_payment["transaction_id"]
            elif initial_paise > 0 and body.initial_type == "outstanding":
                opening_credit_id = str(uuid.uuid4())
                opening_credit_reference = _khata_ref("CRD")
                opening_credit_at = iso(now_utc())
                await db.customer_credit_invoices.insert_one({
                    "id": opening_credit_id,
                    "credit_reference": opening_credit_reference,
                    "customer_id": customer["id"],
                    "session_id": None,
                    "session_game_type": None,
                    "table_number": "Opening Balance",
                    "customer_name_at_time": name,
                    "amount_paise": initial_paise,
                    "remaining_paise": initial_paise,
                    "status": "open",
                    "idempotency_key": f"opening-outstanding-{customer['id']}",
                    "is_opening_balance": True,
                    "created_at": opening_credit_at,
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)
                await db.customer_ledger.insert_one({
                    "id": str(uuid.uuid4()),
                    "transaction_id": opening_credit_reference,
                    "customer_id": customer["id"],
                    "type": "credit_add",
                    "amount_paise": initial_paise,
                    "invoice_id": opening_credit_id,
                    "session_id": None,
                    "table_number": "Opening Balance",
                    "game_type": None,
                    "sequence": 1,
                    "is_opening_balance": True,
                    "created_at": opening_credit_at,
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)
                summary = await _khata_refresh_account(customer["id"], mongo_session)
                customer.update(summary)
                customer["opening_credit_reference"] = opening_credit_reference
    customer.pop("_id", None)
    customer["outstanding"] = _paise_to_money(customer.get("outstanding_paise", 0))
    customer["advance"] = _paise_to_money(customer.get("advance_paise", 0))
    await invalidate_app_cache_namespace("credit")
    return customer


@api.get("/credit/customers/{customer_id}")
async def khata_customer_detail(customer_id: str, user=Depends(require_permission("view_credit"))):
    cache_name = _credit_cache_name("customer_detail", customer_id)
    cached = await get_app_cache("credit", cache_name)
    if cached is not None:
        return cached

    customer = await _khata_customer_or_404(customer_id)
    # This is a read-only request: calculate the account summary without
    # updating the customer document as a side effect.
    summary = await _khata_refresh_account(customer_id, persist=False)
    customer.update(summary)
    invoices = await db.customer_credit_invoices.find({"customer_id": customer_id}, {"_id": 0}).sort("created_at", -1).to_list(None)
    ledger = await db.customer_ledger.find({"customer_id": customer_id}, {"_id": 0}).sort([("created_at", -1), ("sequence", -1)]).to_list(None)
    for invoice in invoices:
        invoice["amount"] = _paise_to_money(invoice.get("amount_paise", 0))
        invoice["remaining"] = _paise_to_money(invoice.get("remaining_paise", 0))
    for entry in ledger:
        entry["amount"] = _paise_to_money(entry.get("amount_paise", 0))
        if entry.get("type") == "payment_received":
            entry["applied_amount"] = _paise_to_money(entry.get("applied_paise", sum(int(a.get("amount_paise", 0) or 0) for a in entry.get("allocations", []))))
            entry["advance_added"] = _paise_to_money(entry.get("advance_created_paise", 0))
    customer["outstanding"] = _paise_to_money(summary["outstanding_paise"])
    customer["advance"] = _paise_to_money(summary["advance_paise"])
    customer["lifetime_credit"] = _paise_to_money(summary["lifetime_credit_paise"])
    customer["lifetime_payments"] = _paise_to_money(summary["lifetime_payments_paise"])
    payload = {"customer": customer, "invoices": invoices, "ledger": ledger}
    await set_app_cache("credit", payload, 60, cache_name)
    return payload


@api.patch("/credit/customers/{customer_id}")
async def khata_update_customer(customer_id: str, body: CustomerUpdate, user=Depends(require_permission("credit_edit_customer"))):
    await _khata_customer_or_404(customer_id)
    update = {}
    if body.name is not None:
        if not body.name.strip():
            raise HTTPException(status_code=400, detail="Customer name cannot be empty")
        update["name"] = body.name.strip()
    if body.mobile is not None:
        mobile = body.mobile.strip()
        if not re.fullmatch(r"[6-9][0-9]{9}", mobile):
            raise HTTPException(status_code=400, detail="Enter a valid 10-digit mobile number")
        update["mobile"] = mobile
    if body.status is not None:
        update["status"] = body.status
    if update:
        update["updated_at"] = iso(now_utc())
        await db.customers.update_one({"id": customer_id}, {"$set": update})
        await invalidate_app_cache_namespace("credit")
    return await _khata_customer_or_404(customer_id)


@api.delete("/credit/customers/{customer_id}")
async def khata_delete_customer(customer_id: str, user=Depends(require_permission("credit_delete_customer"))):
    """Soft-delete an account only when no debt or advance remains.

    Ledger and receipt history are retained for audit purposes.
    """
    customer = await _khata_customer_or_404(customer_id)
    summary = await _khata_refresh_account(customer_id)
    outstanding = int(summary.get("outstanding_paise", 0) or 0)
    advance = int(summary.get("advance_paise", 0) or 0)
    if outstanding > 0:
        raise HTTPException(status_code=409, detail="This account still has outstanding debt. Settle it before deleting.")
    if advance > 0:
        raise HTTPException(status_code=409, detail="This account still has an advance balance. Refund or reconcile it before deleting.")
    result = await db.customers.update_one(
        {"id": customer_id, "status": {"$ne": "deleted"}},
        {"$set": {
            "status": "deleted",
            "deleted_at": iso(now_utc()),
            "deleted_by": user.get("id"),
            "deleted_by_name": user.get("name", ""),
        }},
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="Customer account was already deleted.")
    await invalidate_app_cache_namespace("credit")
    return {"success": True, "customer_id": customer_id}


@api.get("/credit/transactions")
async def khata_transactions(customer_id: Optional[str] = None, customer_search: Optional[str] = None,
                             transaction_type: Optional[str] = None, start: Optional[str] = None,
                             end: Optional[str] = None, staff: Optional[str] = None,
                             limit: int = Query(default=250, ge=1, le=500), user=Depends(require_permission("view_credit"))):
    cache_name = _credit_cache_name("transactions", customer_id, customer_search, transaction_type, start, end, staff, limit)
    cached = await get_app_cache("credit", cache_name)
    if cached is not None:
        return cached
    query = {}
    if customer_id:
        query["customer_id"] = customer_id
    elif customer_search and customer_search.strip():
        import re
        pattern = re.escape(customer_search.strip())
        matched_customers = await db.customers.find(
            {"$or": [{"name": {"$regex": pattern, "$options": "i"}}, {"mobile": {"$regex": pattern, "$options": "i"}}, {"customer_code": {"$regex": pattern, "$options": "i"}}]},
            {"_id": 0, "id": 1},
        ).to_list(1000)
        matched_ids = [item["id"] for item in matched_customers]
        if not matched_ids:
            await set_app_cache("credit", [], 60, cache_name)
            return []
        query["customer_id"] = {"$in": matched_ids}
    if transaction_type and transaction_type != "all":
        query["type"] = transaction_type
    if staff and staff.strip():
        query["created_by_name"] = {"$regex": staff.strip(), "$options": "i"}
    if start or end:
        query["created_at"] = {}
        if start:
            query["created_at"]["$gte"] = iso(_parse_date(start))
        if end:
            end_day = date.fromisoformat(end[:10]) + timedelta(days=1)
            end_local = datetime.combine(end_day, datetime.min.time(), tzinfo=CLUB_TIMEZONE)
            query["created_at"]["$lt"] = iso(end_local.astimezone(timezone.utc))
    rows = await db.customer_ledger.find(query, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    ids = list({row.get("customer_id") for row in rows if row.get("customer_id")})
    customers = await db.customers.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1, "mobile": 1}).to_list(len(ids)) if ids else []
    customer_map = {c["id"]: c for c in customers}
    for row in rows:
        row["amount"] = _paise_to_money(row.get("amount_paise", 0))
        if row.get("type") == "payment_received":
            row["applied_amount"] = _paise_to_money(row.get("applied_paise", sum(int(a.get("amount_paise", 0) or 0) for a in row.get("allocations", []))))
            row["advance_added"] = _paise_to_money(row.get("advance_created_paise", 0))
        row["customer"] = customer_map.get(row.get("customer_id"), {})
    await set_app_cache("credit", rows, 60, cache_name)
    return rows


@api.get("/credit/receipts")
async def khata_receipts(limit: int = Query(default=250, ge=1, le=500), user=Depends(require_permission("view_credit"))):
    cache_name = _credit_cache_name("receipts", limit)
    cached = await get_app_cache("credit", cache_name)
    if cached is not None:
        return cached
    rows = await db.customer_ledger.find({"type": "payment_received"}, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    ids = list({row.get("customer_id") for row in rows if row.get("customer_id")})
    customers = await db.customers.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1, "mobile": 1}).to_list(len(ids)) if ids else []
    customer_map = {c["id"]: c for c in customers}
    for row in rows:
        row["amount"] = _paise_to_money(row.get("amount_paise", 0))
        row["applied_amount"] = _paise_to_money(row.get("applied_paise", sum(int(a.get("amount_paise", 0) or 0) for a in row.get("allocations", []))))
        row["advance_added"] = _paise_to_money(row.get("advance_created_paise", 0))
        row["customer"] = customer_map.get(row.get("customer_id"), {})
    await set_app_cache("credit", rows, 120, cache_name)
    return rows


@api.get("/credit/receipts/{transaction_id}")
async def khata_receipt_detail(transaction_id: str, user=Depends(require_permission("view_credit"))):
    entry = await db.customer_ledger.find_one({"$or": [{"id": transaction_id}, {"transaction_id": transaction_id}], "type": "payment_received"}, {"_id": 0})
    if not entry:
        raise HTTPException(status_code=404, detail="Payment receipt not found")
    customer = await _khata_customer_or_404(entry["customer_id"])
    entry["amount"] = _paise_to_money(entry.get("amount_paise", 0))
    entry["applied_amount"] = _paise_to_money(entry.get("applied_paise", sum(int(a.get("amount_paise", 0) or 0) for a in entry.get("allocations", []))))
    entry["advance_added"] = _paise_to_money(entry.get("advance_created_paise", 0))
    entry["customer"] = customer
    entry["allocations"] = [{**a, "amount": _paise_to_money(a.get("amount_paise", 0))} for a in entry.get("allocations", [])]
    account = await _khata_refresh_account(customer["id"])
    entry["previous_outstanding"] = _paise_to_money(entry.get("outstanding_before_paise", 0))
    entry["remaining_outstanding"] = _paise_to_money(entry.get("outstanding_after_paise", account["outstanding_paise"]))
    entry["advance_balance"] = _paise_to_money(entry.get("advance_after_paise", account["advance_paise"]))
    return entry


@api.post("/credit/customers/{customer_id}/payments")
async def khata_receive_payment(customer_id: str, body: CustomerPaymentCreate, user=Depends(require_permission("credit_record_payment"))):
    amount_paise = _money_to_paise(body.amount)
    if amount_paise <= 0:
        raise HTTPException(status_code=400, detail="Payment must be greater than zero")

    def validate_idempotent_payment(existing_payment):
        # An idempotency key identifies one exact payment request. Reusing it
        # for another customer or a different payment payload must not silently
        # return an unrelated transaction.
        if (
            existing_payment.get("type") != "payment_received"
            or existing_payment.get("customer_id") != customer_id
            or int(existing_payment.get("amount_paise", 0) or 0) != amount_paise
            or existing_payment.get("method") != body.method
        ):
            raise HTTPException(status_code=409, detail="Idempotency key was already used for a different payment")
        return existing_payment

    existing = await db.customer_ledger.find_one(
        {"idempotency_key": body.idempotency_key},
        {"_id": 0},
    )
    if existing:
        payment = validate_idempotent_payment(existing)
        payment["amount"] = _paise_to_money(payment.get("amount_paise", 0))
        return {"payment": payment, "duplicate": True}

    duplicate = False
    try:
        async with await client.start_session() as mongo_session:
            async with mongo_session.start_transaction():
                await _khata_customer_or_404(customer_id, mongo_session)
                existing = await db.customer_ledger.find_one(
                    {"idempotency_key": body.idempotency_key},
                    {"_id": 0},
                    session=mongo_session,
                )
                if existing:
                    payment = validate_idempotent_payment(existing)
                    duplicate = True
                else:
                    payment = await _khata_apply_payment(
                        customer_id, amount_paise, body.method, body.notes, user, mongo_session,
                        idempotency_key=body.idempotency_key,
                    )
                    account_snapshot = await _khata_refresh_account(customer_id, mongo_session)
                    await db.customer_ledger.update_one(
                        {"id": payment["id"], "customer_id": customer_id, "type": "payment_received"},
                        {"$set": {
                            "outstanding_after_paise": account_snapshot["outstanding_paise"],
                            "advance_after_paise": account_snapshot["advance_paise"],
                        }},
                        session=mongo_session,
                    )
                    payment["outstanding_after_paise"] = account_snapshot["outstanding_paise"]
                    payment["advance_after_paise"] = account_snapshot["advance_paise"]
    except DuplicateKeyError:
        # Two requests can both pass the pre-check. The unique idempotency
        # index lets only one transaction commit; the loser resolves to the
        # committed payment instead of exposing a duplicate-key error.
        existing = await db.customer_ledger.find_one(
            {"idempotency_key": body.idempotency_key},
            {"_id": 0},
        )
        if not existing:
            raise
        payment = validate_idempotent_payment(existing)
        payment["amount"] = _paise_to_money(payment.get("amount_paise", 0))
        return {"payment": payment, "duplicate": True}

    payment["amount"] = _paise_to_money(payment.get("amount_paise", 0))
    if not duplicate:
        await invalidate_app_cache_namespace("credit")
        await invalidate_app_cache_namespace("financial_reports")
    return {"payment": payment, "duplicate": duplicate}


async def _next_session_invoice_number():
    """Return the next club-wide session invoice number for the current year."""
    year = local_now().strftime("%y")
    counter = await db.counters.find_one_and_update(
        {"_id": f"session_invoice_{year}"},
        [{"$set": {"sequence": {"$add": [{"$ifNull": ["$sequence", 547]}, 1]}}}],
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    return f"INV-A{counter['sequence']}-{year}"


@api.post("/sessions/{session_id}/end-to-credit")
async def end_session_to_customer_credit(session_id: str, body: EndSessionToCredit, user=Depends(require_permission("sessions_end"))):
    """Finalize a session into a customer's Khata. Does not create a normal session bill or revenue payment."""
    existing_invoice = await db.customer_credit_invoices.find_one({"session_id": session_id}, {"_id": 0})
    if existing_invoice:
        if existing_invoice.get("idempotency_key") == body.idempotency_key and existing_invoice.get("customer_id") == body.customer_id:
            account = await _khata_refresh_account(body.customer_id)
            payment = await db.customer_ledger.find_one({"session_id": session_id, "type": "payment_received"}, {"_id": 0})
            return {
                "success": True, "duplicate": True, "id": session_id, "session_id": session_id,
                "invoice_no": (await db.sessions.find_one({"id": session_id}, {"_id": 0, "invoice_no": 1}) or {}).get("invoice_no"),
                "customer_id": body.customer_id,
                "credit_reference": existing_invoice.get("credit_reference"),
                "credit_added": _paise_to_money(existing_invoice.get("amount_paise", 0)),
                "credit_remaining": _paise_to_money(existing_invoice.get("remaining_paise", existing_invoice.get("amount_paise", 0))),
                "payment_received": _paise_to_money(payment.get("amount_paise", 0) if payment else 0),
                "outstanding": _paise_to_money(account["outstanding_paise"]),
                "advance": _paise_to_money(account["advance_paise"]),
                "payment_transaction_id": payment.get("transaction_id") if payment else None,
            }
        raise HTTPException(status_code=409, detail="This session has already been added to customer credit")
    existing_session = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not existing_session or existing_session.get("status") != "active":
        raise HTTPException(status_code=400, detail="Session is not active")
    customer = await _khata_customer_or_404(body.customer_id)
    preview = await finalize_preview(session_id, user)
    s = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not s or s.get("status") != "active":
        raise HTTPException(status_code=409, detail="Session is no longer active")
    snapshot = body.freeze_snapshot.dict() if body.freeze_snapshot else preview.get("freeze_snapshot", {})
    table_amount = float(snapshot.get("table_amount", 0) or 0)
    snacks_amount = float(snapshot.get("snacks_amount", 0) or 0)
    rd_amount = float(snapshot.get("rd_amount", preview.get("rd_amount", 0)) or 0)
    rd_additional = 0.0 if s.get("game_timer_enabled") else rd_amount
    happy_hour_discount = _happy_hour_table_adjustment(s, table_amount, rd_amount)
    net_table_amount = round(max(0.0, table_amount - happy_hour_discount), 2)
    gross = round(net_table_amount + rd_additional + snacks_amount, 2)
    discount = float(body.discount or 0)
    if discount > gross:
        raise HTTPException(status_code=400, detail="Discount cannot exceed bill subtotal")
    subtotal = gross - discount
    tax_amount = round(subtotal * float(body.tax_percent or 0) / 100, 2)
    grand_total_exact = round(subtotal + tax_amount, 2)
    grand_total = int(round(grand_total_exact))
    bill_paise = _money_to_paise(grand_total)
    payment_paise = _money_to_paise(body.payment_received)
    if payment_paise < 0 or payment_paise > 10000000000:
        raise HTTPException(status_code=400, detail="Invalid payment amount")
    now = now_utc()
    end_value = snapshot.get("end_time") or iso(now)
    credit_reference = _khata_ref("CRD")
    invoice_id = str(uuid.uuid4())
    invoice_no = await _next_session_invoice_number()
    payment_result = None

    async with await client.start_session() as mongo_session:
        async with mongo_session.start_transaction():
            await _khata_customer_or_404(body.customer_id, mongo_session)
            current = await db.sessions.find_one({"id": session_id}, {"_id": 0}, session=mongo_session)
            if not current or current.get("status") != "active":
                raise HTTPException(status_code=409, detail="Session was already finalized")
            if await db.customer_credit_invoices.find_one({"session_id": session_id}, {"_id": 0}, session=mongo_session):
                raise HTTPException(status_code=409, detail="This session has already been added to customer credit")
            invoice = {
                "id": invoice_id,
                "credit_reference": credit_reference,
                "customer_id": body.customer_id,
                "session_id": session_id,
                "session_game_type": current.get("game_type"),
                "table_number": current.get("table_number"),
                "customer_name_at_time": current.get("customer_name", ""),
                "amount_paise": bill_paise,
                "remaining_paise": bill_paise,
                "status": "open" if bill_paise else "settled",
                "idempotency_key": body.idempotency_key,
                "created_at": iso(now),
                "created_by": user.get("id"),
                "created_by_name": user.get("name", ""),
            }
            await db.customer_credit_invoices.insert_one(invoice, session=mongo_session)
            await db.customer_ledger.insert_one({
                "id": str(uuid.uuid4()), "transaction_id": credit_reference,
                "customer_id": body.customer_id, "type": "credit_add", "amount_paise": bill_paise,
                "invoice_id": invoice_id, "session_id": session_id,
                "table_number": current.get("table_number"), "game_type": current.get("game_type"),
                "sequence": 1, "created_at": iso(now), "created_by": user.get("id"), "created_by_name": user.get("name", ""),
            }, session=mongo_session)

            # Apply available customer advance to this session invoice first.
            # Any payment received at checkout is then allocated to the remaining
            # invoice balance by the existing payment-allocation logic.
            advance_to_apply = await _khata_apply_advance_to_invoice(
                body.customer_id, invoice_id, bill_paise, user, mongo_session,
                session_id=session_id,
                table_number=current.get("table_number"),
                game_type=current.get("game_type"),
                created_at=now,
            )

            if payment_paise > 0:
                payment_result = await _khata_apply_payment(
                    body.customer_id, payment_paise, body.payment_method, body.payment_notes, user, mongo_session,
                    current_invoice_id=invoice_id, idempotency_key=body.idempotency_key, created_at=now,
                    session_id=session_id, sequence=3,
                )

            # Read the invoice balance after applying existing advance and
            # any payment received at this checkout.
            credit_invoice_after_payment = await db.customer_credit_invoices.find_one(
                {"id": invoice_id}, {"_id": 0, "remaining_paise": 1}, session=mongo_session
            )
            credit_remaining_paise = int((credit_invoice_after_payment or {}).get("remaining_paise", bill_paise) or 0)
            credit_remaining = _paise_to_money(credit_remaining_paise)

            # Keep the bill's payment breakdown truthful: record money received
            # separately from the unpaid balance carried on the customer's Khata.
            session_payments = []
            if payment_paise > 0:
                session_payments.append({"method": body.payment_method, "amount": _paise_to_money(payment_paise)})
            if credit_remaining_paise > 0:
                session_payments.append({"method": "credit", "amount": credit_remaining})
            if credit_remaining_paise > 0 and payment_paise > 0:
                recorded_payment_method = "split"
            elif credit_remaining_paise > 0:
                recorded_payment_method = "credit"
            elif payment_paise > 0:
                recorded_payment_method = body.payment_method
            else:
                recorded_payment_method = "credit"

            session_update = {
                "end_time": end_value,
                "duration_minutes": int(snapshot.get("duration_minutes", 0) or 0),
                "duration_seconds": int(snapshot.get("duration_seconds", 0) or 0),
                "table_amount": table_amount, "happy_hour_discount_amount": happy_hour_discount,
                "net_table_amount": net_table_amount, "rd_amount": rd_amount,
                "discount": discount, "tax_percent": float(body.tax_percent or 0),
                "tax_amount": tax_amount, "grand_total": grand_total,
                "grand_total_exact": grand_total_exact, "status": "completed",
                "ended_at": end_value, "ended_by": user.get("id"), "ended_by_name": user.get("name", ""),
                "invoice_no": invoice_no,
                "payment_method": recorded_payment_method, "payments": session_payments,
                "payment_received_amount": _paise_to_money(payment_paise),
                "credit_remaining": credit_remaining,
                "credit_amount": credit_remaining,
                "advance_applied": _paise_to_money(advance_to_apply),
                "payment_notes": body.payment_notes or "",
                "billing_type": "credit",
                "credit_customer_id": body.customer_id, "credit_reference": credit_reference,
                "credit_customer_name": customer.get("name", ""),
                "credit_invoice_id": invoice_id, "credit_payment_id": payment_result.get("id") if payment_result else None,
            }
            session_update_result = await db.sessions.update_one(
                {"id": session_id, "status": "active"},
                {"$set": session_update},
                session=mongo_session,
            )
            if session_update_result.modified_count != 1:
                raise HTTPException(status_code=409, detail="Session was finalized by another request")
            await db.tables.update_one({"id": current["table_id"]}, {"$set": {"status": "available"}}, session=mongo_session)
            if current.get("ps5_booking_id"):
                await db.ps5_bookings.update_one({"id": current["ps5_booking_id"], "status": "started"}, {"$set": {"status": "completed", "completed_at": end_value}}, session=mongo_session)
            account = await _khata_refresh_account(body.customer_id, mongo_session)
            if payment_result:
                await db.customer_ledger.update_one(
                    {"id": payment_result["id"]},
                    {"$set": {"outstanding_after_paise": account["outstanding_paise"], "advance_after_paise": account["advance_paise"]}},
                    session=mongo_session,
                )
                payment_result["outstanding_after_paise"] = account["outstanding_paise"]
                payment_result["advance_after_paise"] = account["advance_paise"]

    await invalidate_app_cache_namespace("credit")
    completed = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    await _clear_qr_customer_pin(session_id)
    return {
        "success": True, "id": session_id, "session_id": session_id, "invoice_no": invoice_no,
        "customer_id": body.customer_id, "customer_name": customer.get("name", ""),
        "credit_reference": credit_reference, "credit_added": _paise_to_money(bill_paise),
        "credit_remaining": credit_remaining,
        "payment_received": _paise_to_money(payment_paise),
        "outstanding": _paise_to_money(account["outstanding_paise"]),
        "advance": _paise_to_money(account["advance_paise"]),
        "payment_transaction_id": payment_result.get("transaction_id") if payment_result else None,
    }

@api.post("/sessions/{session_id}/continue-normal")
async def continue_membership_as_normal(session_id: str, body: TimerExtend, user=Depends(require_permission("sessions_resume"))):
    """Convert an exhausted PS5 membership session into paid PS5 time in-place.

    The membership portion remains in the same session's audit history. A paid
    fixed timer block is appended; no second session is created and snacks stay
    attached exactly once.
    """
    session = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    if not session or session.get("status") != "active" or session.get("billing_type") != "membership":
        raise HTTPException(status_code=400, detail="Active membership session not found")
    if not session.get("membership_exhausted"):
        raise HTTPException(status_code=409, detail="Membership allowance has not been exhausted")

    duration = int(body.duration_minutes)
    if duration not in (30, 60, 90, 120):
        raise HTTPException(status_code=400, detail="Choose a 30, 60, 90, or 120 minute paid PS5 block")

    now = now_utc()
    player_count = int(session.get("player_count") or session.get("membership_player_count") or 1)
    pricing = session.get("pricing_snapshot") or await _get_game_pricing()
    extension_seconds = duration * 60
    if session.get("ps5_auto_end_at"):
        cutoff = _ps5_parse_datetime(session["ps5_auto_end_at"])
        remaining_to_cutoff = int((cutoff - now).total_seconds())
        if remaining_to_cutoff <= 0:
            raise HTTPException(status_code=409, detail="The next reservation start time has been reached. This session must end.")
        extension_seconds = min(extension_seconds, remaining_to_cutoff)
        duration = max(1, math.ceil(extension_seconds / 60))

    segment = _new_fixed_segment("ps5", player_count, duration, now, pricing)
    if extension_seconds != duration * 60:
        segment["duration_seconds"] = extension_seconds
        segment["duration_minutes"] = duration
        segment["amount"] = _fixed_block_price(
            "ps5", player_count, int(math.ceil(extension_seconds / 1800) * 30), pricing
        )

    segments = list(session.get("game_billing_segments") or [])
    segments.append(segment)
    update = {
        "billing_type": "normal",
        "membership_converted": True,
        "membership_conversion_at": iso(now),
        "membership_conversion_player_count": player_count,
        "membership_history": {
            "membership_id": session.get("membership_id"),
            "plan": session.get("membership_plan"),
            "player_count": session.get("membership_player_count") or player_count,
            "exhausted_at": session.get("pause_started_at"),
            "converted_at": iso(now),
        },
        "membership_exhausted": False,
        "membership_id": None,
        "membership_usage_cursor": None,
        "is_paused": False,
        "pause_started_at": None,
        "pause_reason": None,
        "game_type": "ps5",
        "game_timer_enabled": True,
        "player_count": player_count,
        "game_billing_segments": segments,
        "timer_mode": "countdown",
        "timer_remaining_seconds": extension_seconds,
        "timer_started_at": iso(now),
        "timer_expired_at": None,
        "duration_minutes": sum(int(x.get("duration_seconds") or int(x.get("duration_minutes") or 0) * 60) for x in segments if x.get("kind") == "fixed") // 60,
        "rate_used": float(_fixed_block_price("ps5", player_count, 60, pricing)),
    }
    result = await db.sessions.update_one(
        {"id": session_id, "status": "active", "billing_type": "membership", "membership_exhausted": True},
        {"$set": update},
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="Session changed while continuing. Refresh and try again.")
    updated = await db.sessions.find_one({"id": session_id}, {"_id": 0})
    updated["table"] = await db.tables.find_one({"id": updated["table_id"]}, {"_id": 0})
    return await _session_with_details(updated)


async def timed_dashboard_query(name, operation):
    start = time.perf_counter()
    try:
        result = await operation
        return result
    finally:
        elapsed_ms = (time.perf_counter() - start) * 1000
        logger.info(
            "DASHBOARD_QUERY name=%s duration_ms=%.2f",
            name,
            elapsed_ms,
        )


# ---- Dashboard ----
@api.get("/dashboard/stats")
async def dashboard_stats(user=Depends(require_permission("view_dashboard"))):
    cached = await get_dashboard_cache("stats")
    if cached is not None:
        return cached

    today_start, today_end = local_day_range()
    today_start_iso, today_end_iso = iso(today_start), iso(today_end)

    tables, active_table_sessions, active_ps5_sessions, completed_today, food_orders_today, membership_payments_today, credit_ledger_today = await asyncio.gather(
        timed_dashboard_query(
            "table_status_summary",
            db.tables.aggregate([
                {
                    "$group": {
                        "_id": None,
                        "total_tables": {
                            "$sum": {"$cond": [{"$ne": ["$game_type", "ps5"]}, 1, 0]}
                        },
                        "total_ps5": {
                            "$sum": {"$cond": [{"$eq": ["$game_type", "ps5"]}, 1, 0]}
                        },
                        "available_tables": {
                            "$sum": {
                                "$cond": [
                                    {"$and": [
                                        {"$ne": ["$game_type", "ps5"]},
                                        {"$eq": ["$status", "available"]},
                                    ]},
                                    1,
                                    0,
                                ]
                            }
                        },
                        "occupied_tables": {
                            "$sum": {
                                "$cond": [
                                    {"$and": [
                                        {"$ne": ["$game_type", "ps5"]},
                                        {"$eq": ["$status", "running"]},
                                    ]},
                                    1,
                                    0,
                                ]
                            }
                        },
                        "available_ps5": {
                            "$sum": {
                                "$cond": [
                                    {"$and": [
                                        {"$eq": ["$game_type", "ps5"]},
                                        {"$eq": ["$status", "available"]},
                                    ]},
                                    1,
                                    0,
                                ]
                            }
                        },
                    }
                },
                {"$project": {"_id": 0}},
            ]).to_list(1),
        ),
        timed_dashboard_query("active_table_sessions", db.sessions.count_documents({"status": "active", "game_type": {"$ne": "ps5"}})),
        timed_dashboard_query("active_ps5_sessions", db.sessions.count_documents({"status": "active", "game_type": "ps5"})),
        timed_dashboard_query(
            "completed_sessions_today",
            db.sessions.find(
                {"status": "completed", "ended_at": {"$gte": today_start_iso, "$lt": today_end_iso}},
                {"_id": 0, "id": 1, "grand_total": 1, "snacks_amount": 1},
            ).to_list(2000),
        ),
        timed_dashboard_query(
            "food_orders_today",
            db.food_orders.find(
                {
                    "status": "completed",
                    "$or": [
                        {"paid_at": {"$gte": today_start_iso, "$lt": today_end_iso}},
                        {"billing_type": "credit", "created_at": {"$gte": today_start_iso, "$lt": today_end_iso}},
                    ],
                },
                {
                    "_id": 0,
                    "final_total": 1,
                    "total": 1,
                    "billing_type": 1,
                },
            ).to_list(2000),
        ),
        timed_dashboard_query(
            "membership_payments_today",
            db.payments.find(
                {"source_type": "membership", "created_at": {"$gte": today_start_iso, "$lt": today_end_iso}},
                {"_id": 0, "amount": 1},
            ).to_list(2000),
        ),
        timed_dashboard_query(
            "credit_invoices_today",
            db.customer_credit_invoices.find(
                {"created_at": {"$gte": today_start_iso, "$lt": today_end_iso},
                 "status": {"$ne": "reversed"}},
                # Credit Added excludes invoices reversed by a payment correction.
                {"_id": 0, "amount_paise": 1},
            ).to_list(5000),
        ),
    )

    # All payment documents represent money actually received today. Do not
    # restrict this query to completed-session IDs: active sessions can receive
    # payments before they are closed. Credit repayments are included here too.
    all_payments_today = await timed_dashboard_query(
        "all_cash_collections_today",
        db.payments.find(
            {"created_at": {"$gte": today_start_iso, "$lt": today_end_iso}},
            {"_id": 0, "amount": 1, "source_type": 1, "method": 1, "status": 1},
        ).to_list(10000),
    )
    credit_recovery_payments = [
        payment for payment in all_payments_today
        if payment.get("source_type") == "customer_credit_payment"
    ]

    table_revenue_today = round(sum(float(s.get("grand_total", 0) or 0) for s in completed_today), 2)
    table_summary = tables[0] if tables else {}
    available = int(table_summary.get("available_tables", 0) or 0)
    occupied = int(table_summary.get("occupied_tables", 0) or 0)
    available_ps5 = int(table_summary.get("available_ps5", 0) or 0)
    total_tables = int(table_summary.get("total_tables", 0) or 0)
    total_ps5 = int(table_summary.get("total_ps5", 0) or 0)

    # Revenue recognises completed food sales even when they were billed on credit.
    food_only_revenue = round(
        sum(float(o.get("final_total", o.get("total", 0)) or 0) for o in food_orders_today),
        2,
    )
    membership_revenue_today = round(sum(float(p.get("amount", 0) or 0) for p in membership_payments_today), 2)
    session_snack_revenue = round(
        sum(float(s.get("snacks_amount", 0) or 0) for s in completed_today),
        2,
    )
    game_revenue_today = round(table_revenue_today - session_snack_revenue, 2)
    today_snacks_revenue = round(session_snack_revenue + food_only_revenue, 2)
    credit_added_today = round(sum(
        int(x.get("amount_paise", 0) or 0) for x in credit_ledger_today
    ) / 100, 2)
    credit_recovered_today = round(
        sum(float(p.get("amount", 0) or 0) for p in credit_recovery_payments),
        2,
    )
    # Today Revenue follows the dashboard definition: sales, credit recovered,
    # and membership payments received today.
    today_revenue = round(
        game_revenue_today
        + today_snacks_revenue
        + credit_recovered_today
        + membership_revenue_today,
        2,
    )
    cash_collected_today = round(
        sum(
            float(p.get("amount", 0) or 0)
            for p in all_payments_today
            if str(p.get("method") or "").lower() != "credit"
            and str(p.get("status") or "").lower() not in {"reversed", "superseded", "void"}
        )
        + sum(
            float(o.get("final_total", o.get("total", 0)) or 0)
            for o in food_orders_today
            if o.get("billing_type") != "credit"
        ),
        2,
    )

    today_sessions = len(completed_today) + active_table_sessions + active_ps5_sessions
    response = {
        "today_revenue": today_revenue,
        "game_revenue": game_revenue_today,
        "cash_collected": cash_collected_today,
        "credit_added": credit_added_today,
        "credit_recovered": credit_recovered_today,
        "membership_revenue": membership_revenue_today,
        "active_sessions": active_table_sessions + active_ps5_sessions,
        "active_table_sessions": active_table_sessions,
        "active_ps5_sessions": active_ps5_sessions,
        "available_tables": available,
        "occupied_tables": occupied,
        "available_ps5": available_ps5,
        "snacks_revenue": today_snacks_revenue,
        "today_sessions": today_sessions,
        "total_tables": total_tables,
        "total_ps5": total_ps5,
    }
    await set_dashboard_cache("stats", response, 10)
    return response

@api.get("/dashboard/charts")
async def dashboard_charts(user=Depends(require_permission("view_dashboard"))):
    cached = await get_dashboard_cache("charts")
    if cached is not None:
        return cached

    # Aggregate daily totals in MongoDB instead of transferring every session
    # and membership payment to Python. Grouping by the first 10 ISO characters
    # preserves the existing date interpretation of datetime.fromisoformat().
    now = datetime.now(timezone.utc)
    daily_start = (now - timedelta(days=6)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    daily_end = now + timedelta(days=1)
    start_iso, end_iso = iso(daily_start), iso(daily_end)

    session_pipeline = [
        {
            "$match": {
                "status": "completed",
                "ended_at": {"$gte": start_iso, "$lt": end_iso},
            }
        },
        {
            "$group": {
                "_id": {"$substrBytes": ["$ended_at", 0, 10]},
                "revenue": {"$sum": {"$ifNull": ["$grand_total", 0]}},
                "sessions": {"$sum": 1},
            }
        },
    ]
    membership_pipeline = [
        {
            "$match": {
                "source_type": "membership",
                "created_at": {"$gte": start_iso, "$lt": end_iso},
            }
        },
        {
            "$group": {
                "_id": {"$substrBytes": ["$created_at", 0, 10]},
                "revenue": {"$sum": {"$ifNull": ["$amount", 0]}},
            }
        },
    ]
    session_daily, membership_daily = await asyncio.gather(
        timed_dashboard_query(
            "charts_daily_revenue_aggregate",
            db.sessions.aggregate(session_pipeline).to_list(10),
        ),
        timed_dashboard_query(
            "charts_membership_revenue_aggregate",
            db.payments.aggregate(membership_pipeline).to_list(10),
        ),
    )

    daily_map = {}
    for row in session_daily:
        try:
            day_key = date.fromisoformat(row["_id"])
        except (TypeError, ValueError):
            continue
        daily_map[day_key] = {
            "revenue": float(row.get("revenue", 0) or 0),
            "sessions": int(row.get("sessions", 0) or 0),
        }

    for row in membership_daily:
        try:
            day_key = date.fromisoformat(row["_id"])
        except (TypeError, ValueError):
            continue
        data = daily_map.setdefault(day_key, {"revenue": 0.0, "sessions": 0})
        data["revenue"] += float(row.get("revenue", 0) or 0)

    daily = []
    for i in range(6, -1, -1):
        d = (now - timedelta(days=i)).date()
        data = daily_map.get(d, {"revenue": 0.0, "sessions": 0})
        daily.append({
            "date": d.strftime("%a"),
            "revenue": round(data["revenue"], 2),
            "sessions": data["sessions"],
        })

    # Snack sales — top 5
    pipeline = [
        {"$match": {"status": "completed"}},
        {"$unwind": "$snacks"},
        {"$group": {"_id": "$snacks.name", "qty": {"$sum": "$snacks.quantity"}, "revenue": {"$sum": "$snacks.subtotal"}}},
        {"$sort": {"qty": -1}},
        {"$limit": 5},
    ]

    # Peak hours are calculated over a rolling 30-day window. This avoids
    # scanning the complete session history on every dashboard chart refresh.
    peak_start_iso = iso(now - timedelta(days=30))
    peak_end_iso = iso(now)
    pipeline2 = [
        {
            "$match": {
                "status": "completed",
                "start_time": {"$gte": peak_start_iso, "$lt": peak_end_iso},
            }
        },
        {"$project": {"hour": {"$hour": {"$dateFromString": {"dateString": "$start_time"}}}}},
        {"$group": {"_id": "$hour", "count": {"$sum": 1}}},
        {"$sort": {"_id": 1}},
    ]
    
    snacks_agg, hours_agg = await asyncio.gather(
        timed_dashboard_query(
            "charts_snack_sales",
            db.sessions.aggregate(pipeline).to_list(10),
        ),
        timed_dashboard_query(
            "charts_peak_hours",
            db.sessions.aggregate(pipeline2).to_list(24),
        ),
    )

    snack_sales = [{"name": x["_id"], "qty": x["qty"], "revenue": round(x["revenue"], 2)} for x in snacks_agg]
    peak = [{"hour": f"{x['_id']:02d}:00", "sessions": x["count"]} for x in hours_agg]
    response = {"daily": daily, "snack_sales": snack_sales, "peak_hours": peak}
    await set_dashboard_cache("charts", response, 300)
    return response

@api.get("/dashboard/recent")
async def dashboard_recent(user=Depends(require_permission("view_dashboard"))):
    cached = await get_dashboard_cache("recent")
    if cached is not None:
        return cached

    # Return only fields rendered by the Dashboard's Recent Sessions and
    # Recent Bills sections. Avoid transferring full session documents.
    sessions, bills = await asyncio.gather(
        db.sessions.find(
            {},
            {
                "_id": 0,
                "id": 1,
                "table_number": 1,
                "customer_name": 1,
                "start_time": 1,
                "status": 1,
            },
        ).sort("start_time", -1).limit(5).to_list(5),
        db.sessions.find(
            {"status": "completed"},
            {
                "_id": 0,
                "id": 1,
                "invoice_no": 1,
                "table_number": 1,
                "duration_minutes": 1,
                "grand_total": 1,
            },
        ).sort("ended_at", -1).limit(5).to_list(5),
    )
    response = {"sessions": sessions, "bills": bills}
    await set_dashboard_cache("recent", response, 15)
    return response


class BillRevisionRequest(BaseModel):
    snacks: Optional[List[dict]] = None
    fixed_duration_minutes: int = Field(default=0, ge=0, le=1440)
    custom_time_minutes: int = Field(default=0, ge=0, le=1440)
    # Backward compatibility for older Bills UI clients.
    add_minutes: int = Field(default=0, ge=0, le=1440)
    custom_amount: float = Field(default=0, ge=0)
    custom_note: str = ""
    additional_payment_method: Optional[Literal["cash", "upi", "card", "bank", "credit"]] = None
    credit_customer_id: Optional[str] = None


@api.get("/bills")
async def list_bills(invoice_no: Optional[str] = None, user=Depends(require_permission("view_bills"))):
    query = {"status": "completed"}
    if invoice_no:
        query["invoice_no"] = {"$regex": re.escape(invoice_no.strip()), "$options": "i"}
    current = await db.sessions.find(query, {"_id": 0}).sort("ended_at", -1).limit(100).to_list(100)
    archived_query = {}
    if invoice_no:
        archived_query["invoice_no"] = {"$regex": re.escape(invoice_no.strip()), "$options": "i"}
    archived = await db.bill_versions.find(archived_query, {"_id": 0}).sort("archived_at", -1).limit(100).to_list(100)
    rows = []
    for item in current:
        item["bill_status"] = "Current"
        item["is_current"] = True
        rows.append(item)
    for item in archived:
        item["bill_status"] = "Superseded"
        item["is_current"] = False
        rows.append(item)
    rows.sort(key=lambda x: x.get("ended_at") or x.get("archived_at") or "", reverse=True)
    return rows[:150]


@api.get("/bills/by-invoice/{invoice_no}")
async def get_bill_by_invoice(invoice_no: str, user=Depends(require_permission("view_bills"))):
    current = await db.sessions.find_one({"invoice_no": invoice_no, "status": "completed"}, {"_id": 0})
    if current:
        current["bill_status"] = "Current"
        current["is_current"] = True
        return current
    archived = await db.bill_versions.find_one({"invoice_no": invoice_no}, {"_id": 0})
    if archived:
        archived["bill_status"] = "Superseded"
        archived["is_current"] = False
        return archived
    raise HTTPException(status_code=404, detail="Bill not found")


@api.get("/bills/snack-options")
async def bill_snack_options(user=Depends(require_permission("bills_revise"))):
    """Return the current snack catalogue for bill revision selection."""
    snacks = await db.snacks.find(
        {"stock_quantity": {"$gt": 0}},
        {"_id": 0, "id": 1, "name": 1, "category": 1, "price": 1, "stock_quantity": 1},
    ).sort("category", 1).to_list(500)
    return snacks


@api.get("/bills/credit-customers")
async def bill_credit_customers(search: str = Query(default="", max_length=100), user=Depends(require_permission("bills_record_payment"))):
    query = {"status": {"$ne": "deleted"}}
    if search.strip():
        escaped = re.escape(search.strip())
        query["$or"] = [
            {"name": {"$regex": escaped, "$options": "i"}},
            {"mobile": {"$regex": escaped, "$options": "i"}},
            {"customer_code": {"$regex": escaped, "$options": "i"}},
        ]
    rows = await db.customers.find(
        query, {"_id": 0, "id": 1, "name": 1, "mobile": 1, "customer_code": 1}
    ).sort("name", 1).limit(50).to_list(50)
    return rows


@api.get("/bills/{invoice_no}/revision-options")
async def bill_revision_options(invoice_no: str, user=Depends(require_permission("bills_revise"))):
    current = await db.sessions.find_one({"invoice_no": invoice_no, "status": "completed"}, {"_id": 0})
    if not current:
        raise HTTPException(status_code=404, detail="Current bill not found")
    if current.get("billing_type") == "membership":
        raise HTTPException(status_code=400, detail="Membership bills cannot be revised through this screen yet.")
    pricing = await _get_game_pricing()
    game_type = _game_type(current)
    player_count = int(current.get("player_count") or 2)
    game_config = (pricing.get("game_configs") or {}).get(game_type) or {}
    fixed_config = game_config.get("fixed_duration") or {}
    enabled_modes = game_config.get("enabled_modes") or []
    durations = fixed_config.get("durations", []) if "fixed_duration" in enabled_modes else []
    prices = (fixed_config.get("prices") or {}).get(str(player_count), {})
    fixed_options = [
        {"duration_minutes": int(duration), "amount": round(float(prices.get(str(duration), 0) or 0), 2)}
        for duration in durations
        if str(duration) in prices and float(prices.get(str(duration), 0) or 0) > 0
    ]
    rate_per_minute = float(current.get("rate_used") or 0) / 60.0
    if rate_per_minute <= 0:
        rate_per_minute = _time_based_rate(game_type, player_count, pricing)
    return {
        "game_type": game_type,
        "player_count": player_count,
        "fixed_options": fixed_options,
        "custom_rate_per_minute": round(rate_per_minute, 4),
        "current_duration_minutes": int(current.get("duration_minutes") or 0),
    }


@api.post("/bills/{invoice_no}/revise")
async def revise_bill(invoice_no: str, body: BillRevisionRequest, user=Depends(require_permission("bills_revise"))):
    current = await db.sessions.find_one({"invoice_no": invoice_no, "status": "completed"}, {"_id": 0})
    if not current:
        raise HTTPException(status_code=404, detail="Current bill not found. Only the latest bill can be edited.")
    if current.get("billing_type") == "membership":
        raise HTTPException(status_code=400, detail="Membership bills cannot be revised through this screen yet.")

    fixed_minutes = int(body.fixed_duration_minutes or 0)
    custom_minutes = int(body.custom_time_minutes or body.add_minutes or 0)
    if fixed_minutes < 0 or custom_minutes < 0 or fixed_minutes > 1440 or custom_minutes > 1440:
        raise HTTPException(status_code=400, detail="Additional time must be between 0 and 1440 minutes.")

    pricing = await _get_game_pricing()
    game_type = _game_type(current)
    player_count = int(current.get("player_count") or 2)
    game_config = (pricing.get("game_configs") or {}).get(game_type) or {}
    fixed_config = game_config.get("fixed_duration") or {}
    enabled_modes = game_config.get("enabled_modes") or []
    fixed_price = 0.0
    if fixed_minutes:
        if "fixed_duration" not in enabled_modes or fixed_minutes not in [int(x) for x in fixed_config.get("durations", [])]:
            raise HTTPException(status_code=400, detail="Selected fixed duration is not configured for this game.")
        fixed_price = _fixed_block_price(game_type, player_count, fixed_minutes, pricing)
        if fixed_price <= 0:
            raise HTTPException(status_code=400, detail="No price is configured for the selected fixed duration.")

    custom_rate_per_minute = float(current.get("rate_used") or 0) / 60.0
    if custom_rate_per_minute <= 0:
        custom_rate_per_minute = _time_based_rate(game_type, player_count, pricing)
    custom_time_amount = round(custom_minutes * custom_rate_per_minute, 2)

    old_snapshot = dict(current)
    old_snapshot.pop("_id", None)
    old_snapshot.update({"archived_at": iso(now_utc()), "superseded_by": None, "bill_status": "Superseded"})

    revised = dict(current)
    revised.pop("_id", None)
    revised_invoice = await _next_session_invoice_number()
    snacks = [dict(x) for x in (body.snacks if body.snacks is not None else current.get("snacks", []))]
    snacks_amount = round(sum(float(x.get("subtotal", float(x.get("price", 0)) * int(x.get("quantity", 1)))) for x in snacks), 2)

    added_minutes = fixed_minutes + custom_minutes
    added_seconds = added_minutes * 60
    duration_seconds = int(current.get("duration_seconds") or int(current.get("duration_minutes", 0)) * 60) + added_seconds
    duration_minutes = int(duration_seconds // 60)
    fixed_price = round(fixed_price, 2)
    added_time_amount = round(fixed_price + custom_time_amount, 2)
    table_amount_before_custom = round(float(current.get("table_amount") or 0) + added_time_amount, 2)
    rd_amount = float(current.get("rd_amount") or 0)
    hh_discount = float(current.get("happy_hour_discount_amount") or 0)
    net_table = max(0.0, round(table_amount_before_custom - hh_discount, 2))
    table_amount = round(table_amount_before_custom + float(body.custom_amount), 2)
    net_table = round(net_table + float(body.custom_amount), 2)
    subtotal = round(net_table + rd_amount + snacks_amount - float(current.get("discount") or 0), 2)
    tax_percent = float(current.get("tax_percent") or 0)
    tax_amount = round(max(0, subtotal) * tax_percent / 100, 2)
    grand_exact = round(max(0, subtotal) + tax_amount, 2)
    grand_total = int(round(grand_exact))

    additions = list(current.get("revision_additions") or [])
    if fixed_minutes:
        additions.append({"kind": "fixed_time", "label": f"Additional fixed time ({fixed_minutes} min)", "duration_minutes": fixed_minutes, "amount": fixed_price})
    if custom_minutes:
        additions.append({"kind": "custom_time", "label": f"Additional custom time ({custom_minutes} min)", "duration_minutes": custom_minutes, "rate_per_minute": round(custom_rate_per_minute, 4), "amount": custom_time_amount})
    if float(body.custom_amount):
        additions.append({"kind": "custom_charge", "label": body.custom_note.strip() or "Additional charge", "amount": round(float(body.custom_amount), 2)})

    revised.update({
        "invoice_no": revised_invoice, "snacks": snacks, "snacks_amount": snacks_amount,
        "duration_seconds": duration_seconds, "duration_minutes": duration_minutes,
        "table_amount": table_amount, "net_table_amount": net_table,
        "tax_amount": tax_amount, "grand_total_exact": grand_exact, "grand_total": grand_total,
        "bill_revision": int(current.get("bill_revision", 0)) + 1,
        "previous_invoice_no": invoice_no,
        "revision_additions": additions,
        "last_revision_addition": {
            "fixed_duration_minutes": fixed_minutes,
            "fixed_duration_amount": fixed_price,
            "custom_time_minutes": custom_minutes,
            "custom_time_rate_per_minute": round(custom_rate_per_minute, 4),
            "custom_time_amount": custom_time_amount,
            "custom_charge_amount": round(float(body.custom_amount), 2),
            "custom_charge_note": body.custom_note.strip(),
        },
        "custom_bill_note": body.custom_note.strip(),
        "custom_bill_amount": round(float(body.custom_amount), 2),
        "revised_at": iso(now_utc()), "revised_by": user.get("id"), "revised_by_name": user.get("name", ""),
    })
    old_snapshot["superseded_by"] = revised_invoice
    old_snapshot["bill_revision"] = int(current.get("bill_revision", 0))

    # Collect only the incremental difference. Existing payment rows and amounts
    # are immutable; the new collection is recorded separately.
    old_total = round(float(current.get("grand_total", 0) or 0), 2)
    additional_due = round(max(0.0, grand_total - old_total), 2)
    if additional_due > 0.005 and not has_permission(user, "bills_record_payment"):
        raise HTTPException(status_code=403, detail="Permission denied: bills_record_payment")
    payment_method = body.additional_payment_method
    if additional_due > 0.005 and not payment_method:
        raise HTTPException(status_code=400, detail="Select how the additional amount will be paid.")
    if payment_method == "credit" and not body.credit_customer_id:
        raise HTTPException(status_code=400, detail="Select an existing Credit Management customer.")
    if payment_method != "credit" and body.credit_customer_id:
        raise HTTPException(status_code=400, detail="A credit customer is only required when Credit is selected.")

    now_value = iso(now_utc())
    new_payment = None
    credit_invoice_id = None
    credit_reference = None
    credit_customer_name = None
    credit_remaining = 0.0
    advance_applied_amount = 0.0

    async with await client.start_session() as mongo_session:
        async with mongo_session.start_transaction():
            latest = await db.sessions.find_one(
                {"id": current["id"], "invoice_no": invoice_no, "status": "completed"},
                {"_id": 0}, session=mongo_session,
            )
            if not latest:
                raise HTTPException(status_code=409, detail="This bill was already revised. Reload the latest bill.")

            if additional_due > 0.005 and payment_method == "credit":
                customer = await _khata_customer_or_404(body.credit_customer_id, mongo_session)
                credit_invoice_id = str(uuid.uuid4())
                credit_reference = _khata_ref("CRD")
                credit_paise = _money_to_paise(additional_due)
                credit_invoice = {
                    "id": credit_invoice_id,
                    "credit_reference": credit_reference,
                    "customer_id": body.credit_customer_id,
                    "bill_revision_invoice_no": revised_invoice,
                    "source_type": "bill_revision",
                    "source_invoice_no": revised_invoice,
                    # Do not set session_id: customer_credit_invoices has a
                    # unique partial index on session_id and a session may have
                    # more than one bill-revision credit entry.
                    "source_session_id": current["id"],
                    "session_game_type": current.get("game_type"),
                    "table_number": current.get("table_number"),
                    "customer_name_at_time": customer.get("name", ""),
                    "amount_paise": credit_paise,
                    "remaining_paise": credit_paise,
                    "status": "open",
                    "idempotency_key": f"bill-revision:{revised_invoice}",
                    "created_at": now_value,
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }
                await db.customer_credit_invoices.insert_one(credit_invoice, session=mongo_session)
                await db.customer_ledger.insert_one({
                    "id": str(uuid.uuid4()),
                    "transaction_id": credit_reference,
                    "customer_id": body.credit_customer_id,
                    "type": "credit_add",
                    "amount_paise": credit_paise,
                    "invoice_id": credit_invoice_id,
                    "bill_revision_invoice_no": revised_invoice,
                    "session_id": current["id"],
                    "table_number": current.get("table_number"),
                    "game_type": current.get("game_type"),
                    "sequence": 1,
                    "created_at": now_value,
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)
                advance_applied_paise = await _khata_apply_advance_to_invoice(
                    body.credit_customer_id, credit_invoice_id, credit_paise, user, mongo_session,
                    session_id=current["id"], table_number=current.get("table_number"),
                    game_type=current.get("game_type"), created_at=now_utc(),
                )
                advance_applied_amount = _paise_to_money(advance_applied_paise)
                invoice_after = await db.customer_credit_invoices.find_one(
                    {"id": credit_invoice_id}, {"_id": 0, "remaining_paise": 1}, session=mongo_session
                )
                credit_remaining = _paise_to_money((invoice_after or {}).get("remaining_paise", credit_paise))
                credit_customer_name = customer.get("name", "")
                revised["credit_customer_id"] = body.credit_customer_id
                revised["credit_customer_name"] = credit_customer_name
                revised["credit_invoice_id"] = credit_invoice_id
                revised["credit_reference"] = credit_reference
                revised["credit_remaining"] = round(float(revised.get("credit_remaining", 0) or 0) + credit_remaining, 2)
                revised["revision_credit_entries"] = list(current.get("revision_credit_entries") or []) + [{
                    "invoice_id": credit_invoice_id,
                    "credit_reference": credit_reference,
                    "customer_id": body.credit_customer_id,
                    "customer_name": credit_customer_name,
                    "amount": additional_due,
                    "remaining": credit_remaining,
                    "invoice_no": revised_invoice,
                }]
                await _khata_refresh_account(body.credit_customer_id, mongo_session)

            elif additional_due > 0.005:
                new_payment = {
                    "id": str(uuid.uuid4()),
                    "session_id": current["id"],
                    "invoice_no": revised_invoice,
                    "amount": additional_due,
                    "method": payment_method,
                    "notes": f"Additional payment for revised bill {revised_invoice}",
                    "table_number": current.get("table_number"),
                    "customer_name": current.get("customer_name") or "",
                    "created_at": now_value,
                    "source_type": "bill_revision_payment",
                    "source_id": revised_invoice,
                }
                await db.payments.insert_one(new_payment, session=mongo_session)

            existing_breakdown = [dict(p) for p in (current.get("payments") or [])]
            if additional_due > 0.005:
                # Keep one visible row per method/customer while retaining each
                # actual cash transaction separately in db.payments.
                merge_target = next((p for p in existing_breakdown
                    if str(p.get("method", "")).lower() == payment_method
                    and (payment_method != "credit" or p.get("credit_customer_id") == body.credit_customer_id)), None)
                if merge_target:
                    merge_target["amount"] = round(float(merge_target.get("amount", 0) or 0) + additional_due, 2)
                    merge_target["source"] = "combined"
                else:
                    existing_breakdown.append({
                        "method": payment_method,
                        "amount": additional_due,
                        "source": "bill_revision",
                        "invoice_no": revised_invoice,
                        "credit_customer_id": body.credit_customer_id if payment_method == "credit" else None,
                        "credit_customer_name": credit_customer_name if payment_method == "credit" else None,
                        "credit_reference": credit_reference if payment_method == "credit" else None,
                    })
            methods = {str(p.get("method", "")).lower() for p in existing_breakdown if float(p.get("amount", 0) or 0) > 0}
            revised["payment_method"] = "split" if len(methods) > 1 else (next(iter(methods)) if methods else None)
            revised["payments"] = existing_breakdown
            previous_cash_received = float(current.get("payment_received_amount", 0) or 0)
            if "payment_received_amount" not in current:
                previous_cash_received = sum(float(p.get("amount", 0) or 0) for p in (current.get("payments") or []) if str(p.get("method", "")).lower() != "credit")
            actual_received = round(previous_cash_received + (additional_due if payment_method and payment_method != "credit" else 0), 2)
            revised["payment_received_amount"] = actual_received
            revised["advance_applied"] = round(float(current.get("advance_applied", 0) or 0) + advance_applied_amount, 2)
            revised["credit_amount"] = round(float(current.get("credit_amount", 0) or 0) + (additional_due if payment_method == "credit" else 0), 2)
            revised["payment_status"] = (
                "paid" if actual_received + float(revised.get("advance_applied", 0) or 0) >= grand_total - 0.005
                else ("partially_paid" if actual_received > 0 or float(revised.get("advance_applied", 0) or 0) > 0 else ("on_credit" if float(revised.get("credit_remaining", 0) or 0) > 0 else "unpaid"))
            )
            revised["additional_payment_method"] = payment_method
            revised["additional_payment_amount"] = additional_due
            revised["revision_payment_recorded_at"] = now_value

            # Snapshot, session update and new payment/credit ledger writes commit together.
            await db.bill_versions.insert_one(old_snapshot, session=mongo_session)
            update_result = await db.sessions.update_one(
                {"id": current["id"], "invoice_no": invoice_no, "status": "completed"},
                {"$set": {k: v for k, v in revised.items() if k != "id"}},
                session=mongo_session,
            )
            if update_result.modified_count != 1:
                raise HTTPException(status_code=409, detail="This bill was already revised. Reload the latest bill.")
            await db.payments.update_many(
                {"session_id": current["id"], "source_type": {"$ne": "customer_credit_payment"}},
                {"$set": {"invoice_no": revised_invoice, "revised_at": revised["revised_at"]}},
                session=mongo_session,
            )

    await invalidate_app_cache_namespace("financial_reports")
    if payment_method == "credit" and body.credit_customer_id:
        await invalidate_app_cache_namespace("credit")
    result = await db.sessions.find_one({"id": current["id"]}, {"_id": 0})
    result["additional_due"] = additional_due
    result["additional_payment_method"] = payment_method
    result["credit_remaining"] = credit_remaining
    return result

class BillPaymentCorrectionRequest(BaseModel):
    scope: Literal["whole_bill", "payment_row"]
    payment_id: Optional[str] = None
    new_method: Literal["cash", "upi", "card", "bank", "credit"]
    credit_customer_id: Optional[str] = None
    reason: str = Field(default="", max_length=500)


@api.get("/bills/{invoice_no}/payment-correction-options")
async def bill_payment_correction_options(
    invoice_no: str,
    user=Depends(require_permission("bills_record_payment")),
):
    current = await db.sessions.find_one(
        {"invoice_no": invoice_no, "status": "completed"}, {"_id": 0}
    )
    if not current:
        raise HTTPException(status_code=404, detail="Current bill not found. Reload the latest bill.")

    rows = await db.payments.find(
        {"session_id": current["id"], "source_type": {"$ne": "customer_credit_payment"},
         "status": {"$nin": ["reversed", "superseded", "void"]}},
        {"_id": 0, "id": 1, "method": 1, "amount": 1, "source_type": 1},
    ).sort("created_at", 1).to_list(1000)

    # Older completed bills may only have the payment breakdown on the session.
    # Expose those rows with stable synthetic IDs so they can be corrected too.
    if not rows:
        rows = [
            {"id": f"legacy:{index}", "method": str(row.get("method") or "cash").lower(),
             "amount": round(float(row.get("amount") or 0), 2), "source_type": "session_breakdown"}
            for index, row in enumerate(current.get("payments") or [])
            if float(row.get("amount") or 0) > 0
        ]
    return {"payments": rows}


@api.post("/bills/{invoice_no}/correct-payment")
async def correct_bill_payment(
    invoice_no: str,
    body: BillPaymentCorrectionRequest,
    user=Depends(require_permission("bills_record_payment")),
):
    """Correct the recorded method, reconciling untouched Khata credit invoices."""
    current = await db.sessions.find_one(
        {"invoice_no": invoice_no, "status": "completed"}, {"_id": 0}
    )
    if not current:
        raise HTTPException(status_code=404, detail="Current bill not found. Reload the latest bill.")

    payment_rows = await db.payments.find(
        {"session_id": current["id"], "source_type": {"$ne": "customer_credit_payment"},
         "status": {"$nin": ["reversed", "superseded", "void"]}},
        {"_id": 0},
    ).sort("created_at", 1).to_list(1000)
    legacy_rows = not payment_rows
    if legacy_rows:
        payment_rows = [
            {"id": f"legacy:{index}", "method": str(row.get("method") or "cash").lower(),
             "amount": round(float(row.get("amount") or 0), 2), "source_type": "session_breakdown"}
            for index, row in enumerate(current.get("payments") or [])
            if float(row.get("amount") or 0) > 0
        ]
    if not payment_rows:
        raise HTTPException(status_code=409, detail="No payment breakdown was found for this bill.")

    if body.scope == "payment_row":
        if not body.payment_id:
            raise HTTPException(status_code=400, detail="Select a payment row to correct.")
        selected_rows = [row for row in payment_rows if row.get("id") == body.payment_id]
        if not selected_rows:
            raise HTTPException(status_code=404, detail="Payment row not found on this bill.")
    else:
        if body.payment_id:
            raise HTTPException(status_code=400, detail="Do not send payment_id when correcting the whole bill.")
        selected_rows = payment_rows

    credit_rows = [row for row in selected_rows if str(row.get("method") or "").lower() == "credit"]
    credit_invoice = None
    if credit_rows:
        credit_invoice_id = current.get("credit_invoice_id")
        if not credit_invoice_id:
            raise HTTPException(status_code=409, detail="The bill's credit invoice reference is missing; reconcile this bill manually.")
        credit_invoice = await db.customer_credit_invoices.find_one(
            {"id": credit_invoice_id, "customer_id": current.get("credit_customer_id")}, {"_id": 0}
        )
        if not credit_invoice:
            raise HTTPException(status_code=409, detail="The linked Khata invoice was not found.")
        credit_amount_paise = sum(_money_to_paise(row.get("amount", 0)) for row in credit_rows)
        if credit_amount_paise != int(credit_invoice.get("amount_paise", 0) or 0):
            raise HTTPException(status_code=409, detail="This bill has a split or partially reconciled credit balance. It needs manual Khata reconciliation.")
        if int(credit_invoice.get("remaining_paise", 0) or 0) != int(credit_invoice.get("amount_paise", 0) or 0):
            raise HTTPException(status_code=409, detail="This credit has already been partly settled or adjusted. Reverse its linked Khata transactions before changing the method.")
        linked_activity = await db.customer_ledger.find_one({
            "customer_id": current.get("credit_customer_id"),
            "$or": [
                {"type": "advance_applied", "invoice_id": credit_invoice_id},
                {"type": "payment_received", "allocations.invoice_id": credit_invoice_id},
            ],
        }, {"_id": 1})
        if linked_activity:
            raise HTTPException(status_code=409, detail="This credit invoice has linked Khata payments or advance allocations and cannot be safely reclassified automatically.")

    if body.new_method == "credit" and credit_rows:
        raise HTTPException(status_code=409, detail="The selected payment already contains Customer Credit. Choose a non-credit method to reverse it, or correct the original credit separately.")

    if body.new_method == "credit" and not credit_rows:
        if not body.credit_customer_id:
            raise HTTPException(status_code=400, detail="Select an existing Credit Management customer.")
        if any(str(row.get("method") or "").lower() == "credit" for row in payment_rows):
            raise HTTPException(status_code=409, detail="This bill already contains a credit payment. Correct the credit row separately.")

    selected_ids = {row["id"] for row in selected_rows if not str(row.get("id", "")).startswith("legacy:")}
    now_value = iso(now_utc())
    correction = {
        "id": str(uuid.uuid4()), "scope": body.scope,
        "payment_ids": [row.get("id") for row in selected_rows],
        "from_methods": sorted({str(row.get("method") or "cash").lower() for row in selected_rows}),
        "to_method": body.new_method,
        "credit_customer_id": body.credit_customer_id if body.new_method == "credit" else None,
        "amount": round(sum(float(row.get("amount") or 0) for row in selected_rows), 2),
        "reason": body.reason.strip(), "corrected_at": now_value,
        "corrected_by": user.get("id"), "corrected_by_name": user.get("name", ""),
    }

    async with await client.start_session() as mongo_session:
        async with mongo_session.start_transaction():
            latest = await db.sessions.find_one(
                {"id": current["id"], "invoice_no": invoice_no, "status": "completed"},
                {"_id": 0}, session=mongo_session,
            )
            if not latest:
                raise HTTPException(status_code=409, detail="Bill changed while correcting payment. Reload and try again.")

            if selected_ids:
                live_rows = await db.payments.find(
                    {"id": {"$in": list(selected_ids)}, "session_id": current["id"],
                     "status": {"$nin": ["reversed", "superseded", "void"]}},
                    {"_id": 0}, session=mongo_session,
                ).to_list(1000)
                if len(live_rows) != len(selected_ids):
                    raise HTTPException(status_code=409, detail="Payment rows changed. Reload the bill before correcting it.")
                # Keep the original transaction immutable for audit history.
                # Its status removes it from effective collection totals; the
                # replacement transaction is written below exactly once.
                await db.payments.update_many(
                    {"id": {"$in": list(selected_ids)}, "session_id": current["id"],
                     "status": {"$nin": ["reversed", "superseded", "void"]}},
                    {"$set": {"status": "reversed", "reversed_at": now_value,
                              "reversed_by": user.get("id"),
                              "reversal_reason": body.reason.strip(),
                              "correction_id": correction["id"],
                              "replaced_by_correction": True}},
                    session=mongo_session,
                )

            # Legacy rows and credit rows live in the session breakdown. Update
            # that source as well; never rely solely on db.payments.
            updated_breakdown = []
            for index, row in enumerate(latest.get("payments") or []):
                selected_legacy_indexes = [int(str(x["id"]).split(":")[1]) for x in selected_rows if str(x.get("id", "")).startswith("legacy:")]
                selected_real_ids = {str(x.get("id")) for x in selected_rows if not str(x.get("id", "")).startswith("legacy:")}
                row_id = str(row.get("id") or "")
                should_change = (
                    (legacy_rows and index in selected_legacy_indexes)
                    or (row_id and row_id in selected_real_ids)
                    or (str(row.get("method") or "").lower() == "credit" and bool(credit_rows))
                )
                updated_breakdown.append({**row, "method": body.new_method} if should_change else row)

            if body.new_method == "credit" and not credit_rows:
                customer = await _khata_customer_or_404(body.credit_customer_id, mongo_session)
                credit_amount_paise = sum(_money_to_paise(row.get("amount", 0)) for row in selected_rows)
                if credit_amount_paise <= 0:
                    raise HTTPException(status_code=400, detail="Selected payment amount must be greater than zero.")
                credit_invoice_id = str(uuid.uuid4())
                credit_reference = _khata_ref("CRD")
                credit_invoice = {
                    "id": credit_invoice_id,
                    "credit_reference": credit_reference,
                    "customer_id": body.credit_customer_id,
                    "source_type": "bill_payment_correction",
                    "source_invoice_no": invoice_no,
                    "source_session_id": current["id"],
                    "session_game_type": current.get("game_type"),
                    "table_number": current.get("table_number"),
                    "customer_name_at_time": customer.get("name", ""),
                    "amount_paise": credit_amount_paise,
                    "remaining_paise": credit_amount_paise,
                    "status": "open",
                    "idempotency_key": f"bill-payment-correction:{correction['id']}",
                    "created_at": now_value,
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                    "correction_id": correction["id"],
                }
                await db.customer_credit_invoices.insert_one(credit_invoice, session=mongo_session)
                await db.customer_ledger.insert_one({
                    "id": str(uuid.uuid4()),
                    "transaction_id": credit_reference,
                    "customer_id": body.credit_customer_id,
                    "type": "credit_add",
                    "amount_paise": credit_amount_paise,
                    "invoice_id": credit_invoice_id,
                    "session_id": current["id"],
                    "invoice_no": invoice_no,
                    "table_number": current.get("table_number"),
                    "game_type": current.get("game_type"),
                    "sequence": 1,
                    "reason": body.reason.strip(),
                    "correction_id": correction["id"],
                    "created_at": now_value,
                    "created_by": user.get("id"),
                    "created_by_name": user.get("name", ""),
                }, session=mongo_session)
                await db.sessions.update_one(
                    {"id": current["id"], "invoice_no": invoice_no},
                    {"$set": {"credit_customer_id": body.credit_customer_id,
                              "credit_customer_name": customer.get("name", ""),
                              "credit_invoice_id": credit_invoice_id,
                              "credit_reference": credit_reference,
                              "credit_remaining": _paise_to_money(credit_amount_paise)}},
                    session=mongo_session,
                )
                correction["credit_invoice_id"] = credit_invoice_id
                correction["credit_reference"] = credit_reference
                await _khata_refresh_account(body.credit_customer_id, mongo_session)
                await invalidate_app_cache_namespace("credit")

            if credit_rows:
                invoice_id = credit_invoice["id"]
                amount_paise = int(credit_invoice.get("amount_paise", 0) or 0)
                changed = await db.customer_credit_invoices.update_one(
                    {"id": invoice_id, "remaining_paise": amount_paise, "status": {"$in": ["open", "partial"]}},
                    {"$set": {"remaining_paise": 0, "status": "reversed",
                              "reversed_paise": amount_paise, "reversed_at": now_value,
                              "reversed_by": user.get("id"), "reversal_reason": body.reason.strip(),
                              "reversal_correction_id": correction["id"]}},
                    session=mongo_session,
                )
                if changed.modified_count != 1:
                    raise HTTPException(status_code=409, detail="Khata invoice changed during correction. Reload and retry.")
                await db.customer_ledger.insert_one({
                    "id": str(uuid.uuid4()), "transaction_id": _khata_ref("REV"),
                    "customer_id": current["credit_customer_id"], "type": "reversal",
                    "amount_paise": amount_paise, "invoice_id": invoice_id,
                    "session_id": current["id"], "reason": body.reason.strip(),
                    "correction_id": correction["id"], "created_at": now_value,
                    "created_by": user.get("id"), "created_by_name": user.get("name", ""),
                }, session=mongo_session)
                await _khata_refresh_account(current["credit_customer_id"], mongo_session)
                await invalidate_app_cache_namespace("credit")

            # A correction is a reversal plus one replacement, never a relabel
            # of the original payment. Credit is represented by its Khata invoice
            # and the session breakdown, not by a cash-collection payment row.
            if body.new_method != "credit":
                replacement_amount = round(sum(float(row.get("amount") or 0) for row in selected_rows), 2)
                customer_doc = await db.customers.find_one(
                    {"id": current.get("credit_customer_id")}, {"_id": 0, "name": 1},
                    session=mongo_session,
                ) if credit_rows else None
                await db.payments.insert_one({
                    "id": str(uuid.uuid4()),
                    "source_type": "bill_payment_correction",
                    "source_id": current["id"],
                    "session_id": current["id"],
                    "invoice_no": invoice_no,
                    "amount": replacement_amount,
                    "method": body.new_method,
                    "notes": f"Replacement payment after correction. {body.reason.strip()}",
                    "table_number": current.get("table_number", ""),
                    "customer_name": (customer_doc or {}).get("name", ""),
                    "created_at": now_value,
                    "correction_id": correction["id"],
                }, session=mongo_session)

            # Rebuild effective non-credit payments from payment documents.
            # Credit rows are added from the session breakdown exactly once.
            all_rows = await db.payments.find(
                {"session_id": current["id"],
                 "source_type": {"$ne": "customer_credit_payment"},
                 "status": {"$nin": ["reversed", "superseded", "void"]}},
                {"_id": 0}, session=mongo_session,
            ).to_list(1000)
            totals = {}
            if legacy_rows:
                for row in updated_breakdown:
                    method = str(row.get("method") or "cash").lower()
                    totals[method] = round(totals.get(method, 0.0) + float(row.get("amount") or 0), 2)
            else:
                for row in all_rows:
                    method = str(row.get("method") or "cash").lower()
                    if method != "credit":
                        totals[method] = round(totals.get(method, 0.0) + float(row.get("amount") or 0), 2)
                for row in updated_breakdown:
                    if str(row.get("method") or "").lower() == "credit":
                        totals["credit"] = round(totals.get("credit", 0.0) + float(row.get("amount") or 0), 2)
            breakdown = [{"method": method, "amount": amount} for method, amount in totals.items() if amount > 0.005]
            methods = {row["method"] for row in breakdown}
            primary_method = "split" if len(methods) > 1 else (next(iter(methods)) if methods else None)
            session_update = {
                "payments": breakdown,
                "payment_method": primary_method,
                "payment_corrections": list(latest.get("payment_corrections") or []) + [correction],
            }
            if credit_rows:
                session_update.update({
                    "credit_customer_id": None,
                    "credit_customer_name": None,
                    "credit_invoice_id": None,
                    "credit_reference": None,
                    "credit_remaining": 0,
                })
            await db.sessions.update_one(
                {"id": current["id"], "invoice_no": invoice_no, "status": "completed"},
                {"$set": session_update},
                session=mongo_session,
            )

    await invalidate_app_cache_namespace("financial_reports")
    if redis_client is not None:
        try:
            await redis_client.delete(
                f"sadda_adda:dashboard:{db.name}:stats",
                f"sadda_adda:dashboard:{db.name}:charts",
                f"sadda_adda:dashboard:{db.name}:recent",
            )
        except Exception:
            logger.warning("Dashboard cache invalidation failed after payment correction", exc_info=True)
    result = await db.sessions.find_one({"id": current["id"]}, {"_id": 0})
    return {"success": True, "correction": correction, "bill": result}


# ---- Reports ----
@api.get("/reports")
async def reports(
    period: str = Query("daily"),
    start: Optional[str] = None,
    end: Optional[str] = None,
    user=Depends(require_permission("view_reports"))
):
    d_start, d_end = _period_range(period, start, end)

    # These five report datasets are independent. Fetch them concurrently so
    # endpoint latency is closer to the slowest query rather than their sum.
    # Keep the original filters, sort order, projections, and result limits.
    sessions, food_orders, membership_payments, customer_credit_payments, credit_bills = await asyncio.gather(
        db.sessions.find(
            {
                "status": "completed",
                "ended_at": {"$gte": iso(d_start), "$lt": iso(d_end)}
            },
            {"_id": 0}
        ).to_list(5000),
        db.food_orders.find(
            {
                "status": "completed",
                "$or": [
                    {"paid_at": {"$gte": iso(d_start), "$lt": iso(d_end)}},
                    {"billing_type": "credit", "created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}}
                ]
            },
            {"_id": 0}
        ).to_list(5000),
        db.payments.find(
            {"source_type": "membership", "created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}},
            {"_id": 0}
        ).sort("created_at", -1).to_list(5000),
        db.payments.find(
            {"source_type": "customer_credit_payment", "created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}},
            {"_id": 0}
        ).sort("created_at", -1).to_list(10000),
        db.customer_credit_invoices.find(
            {"created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}},
            {"_id": 0}
        ).sort("created_at", -1).to_list(10000),
    )

    membership_revenue = round(
        sum(float(p.get("amount", 0)) for p in membership_payments),
        2
    )
    # Customer credit repayments become revenue only when money is actually received.
    customer_credit_revenue = round(
        sum(float(p.get("amount", 0)) for p in customer_credit_payments), 2
    )
    for bill in credit_bills:
        bill["customer_name"] = bill.get("customer_name_at_time") or "Customer"
        bill["amount"] = _paise_to_money(bill.get("amount_paise", 0))
        bill["remaining"] = _paise_to_money(bill.get("remaining_paise", 0))
        bill["bill_label"] = f"Added to Credit — {bill['customer_name']}"

    # Tag session rows with their settlement type so the Revenue > Bills table
    # can distinguish normal paid bills from bills transferred to customer credit.
    credit_by_session = {
        bill.get("session_id"): bill
        for bill in credit_bills
        if bill.get("session_id")
    }
    for session in sessions:
        credit_bill = credit_by_session.get(session.get("id"))
        session["billing_type"] = "credit" if credit_bill else "paid"
        session["credit_customer_name"] = (
            credit_bill.get("customer_name") if credit_bill else None
        )
        session["credit_reference"] = (
            credit_bill.get("credit_reference") if credit_bill else None
        )

    # Session payments are the actual cash/UPI/card collections. A session settled
    # to customer credit has no session payment here, so its invoice is not revenue yet.
    session_payments = await db.payments.find(
        {
            "session_id": {"$in": [x.get("id") for x in sessions if x.get("id")]},
            "source_type": {"$ne": "customer_credit_payment"},
            "status": {"$nin": ["reversed", "superseded", "void"]},
            "created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}
        },
        {"_id": 0}
    ).to_list(10000)
    table_revenue = round(sum(float(p.get("amount", 0)) for p in session_payments), 2)

    session_payment_methods = {}
    for payment in session_payments:
        session_id = payment.get("session_id")
        method = (payment.get("method") or "").strip().lower()
        if session_id and method:
            methods = session_payment_methods.setdefault(session_id, [])
            if method not in methods:
                methods.append(method)

    total_sessions = len(sessions)

    # Snacks attached to table sessions
    session_snack_revenue = round(
        sum(float(s.get("snacks_amount", 0)) for s in sessions),
        2
    )

    # Food-only revenue
    food_only_revenue = round(
        sum(float(o.get("final_total", o.get("total", 0))) for o in food_orders if o.get("billing_type") != "credit"),
        2
    )

    # Combined snack revenue
    snack_revenue = round(
        session_snack_revenue + food_only_revenue,
        2
    )

    # Total revenue
    total_revenue = round(
        table_revenue
        + food_only_revenue
        + membership_revenue
        + customer_credit_revenue,
        2
    )

    avg_duration = round(sum(s.get("duration_minutes", 0) for s in sessions) / total_sessions, 1) if total_sessions else 0
    # best tables
    table_totals = {}
    for s in sessions:
        k = s.get("table_number", "?")
        table_totals[k] = table_totals.get(k, 0) + s.get("grand_total", 0)
    best_tables = sorted([{"table": k, "revenue": round(v, 2)} for k, v in table_totals.items()], key=lambda x: -x["revenue"])[:5]
        # Best snacks
    snack_totals = {}

    # Snacks sold with table sessions
    for s in sessions:
        for item in s.get("snacks", []):
            n = item["name"]

            snack_totals[n] = snack_totals.get(
                n,
                {"qty": 0, "revenue": 0}
            )

            snack_totals[n]["qty"] += int(
                item.get("quantity", 0)
            )

            snack_totals[n]["revenue"] += float(
                item.get("subtotal", 0)
            )

        # Food-only snacks
    for order in food_orders:
        for item in order.get("items", []):
            n = item["name"]

            snack_totals[n] = snack_totals.get(
                n,
                {"qty": 0, "revenue": 0}
            )

            snack_totals[n]["qty"] += int(
                item.get("quantity", 0)
            )

            snack_totals[n]["revenue"] += float(
                item.get("subtotal", 0)
            )

    # Best snacks
    best_snacks = sorted(
        [
            {
                "name": n,
                **v,
                "revenue": round(v["revenue"], 2)
            }
            for n, v in snack_totals.items()
        ],
        key=lambda x: -x["qty"],
    )[:5]


    # Detailed snack sales
    snack_details = []

    # Table sessions
    for s in sessions:
        snacks = s.get("snacks", [])

        if not snacks:
            continue

        snack_list = []
        total_qty = 0
        snack_detail_revenue = 0

        for item in snacks:
            quantity = int(item.get("quantity", 0))
            revenue = float(item.get("subtotal", 0))

            snack_list.append({
                "name": item.get("name", ""),
                "quantity": quantity,
            })

            total_qty += quantity
            snack_detail_revenue += revenue

        credit_bill = credit_by_session.get(s.get("id"))
        payment_methods = session_payment_methods.get(s.get("id"), [])
        if not payment_methods and s.get("payment_method"):
            payment_methods = [str(s.get("payment_method")).lower()]

        snack_details.append({
            "source": "table",
            "table_number": s.get("table_number", "?"),
            "customer_name": s.get("customer_name", ""),
            "billing_type": "credit" if credit_bill or s.get("payment_method") == "credit" else "paid",
            "credit_customer_name": (
                credit_bill.get("customer_name")
                if credit_bill
                else s.get("credit_customer_name") or s.get("customer_name", "")
            ),
            "payment_method": ", ".join(method.upper() for method in payment_methods) if payment_methods else "—",
            "snacks": snack_list,
            "total_qty": total_qty,
            "revenue": round(snack_detail_revenue, 2),
            "sold_at": s.get(
                "ended_at",
                s.get("start_time", "")
            ),
        })


    # Food Only orders
    for order in food_orders:
        items = order.get("items", [])

        if not items:
            continue

        snack_list = []
        total_qty = 0
        snack_detail_revenue = 0
        for item in items:
            quantity = int(item.get("quantity", 0))
            revenue = float(item.get("subtotal", 0))

            snack_list.append({
                "name": item.get("name", ""),
                "quantity": quantity,
            })

            total_qty += quantity
            snack_detail_revenue += revenue

        is_credit_order = order.get("billing_type") == "credit"
        snack_details.append({
            "source": "food_only",
            "table_number": "Food Only",
            "customer_name": order.get("customer_name", ""),
            "billing_type": "credit" if is_credit_order else "paid",
            "credit_customer_name": (
                order.get("credit_customer_name") if is_credit_order else None
            ),
            "payment_method": (
                "—" if is_credit_order
                else str(order.get("payment_method") or "cash").upper()
            ),
            "snacks": snack_list,
            "total_qty": total_qty,
            "revenue": round(snack_detail_revenue, 2),
            "sold_at": (
                order.get("created_at", "")
                if is_credit_order
                else order.get("paid_at") or order.get("created_at", "")
            ),
        })


    # Sort all snack sales
    snack_details.sort(
        key=lambda x: x.get("sold_at", ""),
        reverse=True
    )


    # Count customers
    customers = len({
        name.strip().lower()
        for name in (
            [s.get("customer_name", "") for s in sessions]
            + [o.get("customer_name", "") for o in food_orders]
            + [p.get("customer_name", "") for p in membership_payments]
        )
        if name and name.strip()
    })


    return {
        "period": period,
        "start": iso(d_start),
        "end": iso(d_end),
        "total_sessions": total_sessions,
        "total_revenue": total_revenue,
        "table_revenue": table_revenue,
        "snack_revenue": snack_revenue,
        "food_only_revenue": food_only_revenue,
        "food_only_orders": len(food_orders),
        "membership_revenue": membership_revenue,
        "membership_payments": membership_payments,
        "customer_credit_revenue": customer_credit_revenue,
        "customer_credit_payments": customer_credit_payments,
        "avg_duration_min": avg_duration,
        "best_tables": best_tables,
        "best_snacks": best_snacks,
        "snack_details": snack_details,
        "total_customers": customers,
        "sessions": sessions,
    }

# ---- Expense Category Management ----

def _clean_category_name(name: str) -> str:
    return " ".join((name or "").strip().split())


def _category_response(category: dict) -> dict:
    return {
        "id": category["id"],
        "name": category["name"],
        "active": category.get("active", True),
        "sort_order": category.get("sort_order", 0),
        "subcategories": [
            {
                "id": s["id"],
                "name": s["name"],
                "active": s.get("active", True),
            }
            for s in category.get("subcategories", [])
        ],
        "created_at": category.get("created_at"),
        "updated_at": category.get("updated_at"),
    }


async def _find_expense_category(category_id: str):
    category = await db.expense_categories.find_one(
        {"id": category_id},
        {"_id": 0}
    )

    if not category:
        raise HTTPException(
            status_code=404,
            detail="Expense category not found"
        )

    return category


@api.get("/expenses/categories")
async def list_expense_categories(
    user=Depends(require_permission("view_expenses"))
):
    cached = await get_app_cache("expenses_setup", "categories")
    if cached is not None:
        return cached
    categories = await db.expense_categories.find(
        {"active": True},
        {"_id": 0}
    ).sort("sort_order", 1).to_list(500)

    result = {}

    for category in categories:
        result[category["name"]] = [
            s["name"]
            for s in category.get("subcategories", [])
            if s.get("active", True)
        ]

    payload = {
        "categories": result,
        "payment_methods": PAYMENT_METHODS,
    }
    await set_app_cache("expenses_setup", payload, 60, "categories")
    return payload


@api.get("/expenses/category-management")
async def expense_category_management(
    user=Depends(require_permission("view_expenses"))
):
    cached = await get_app_cache("expenses_setup", "category_management")
    if cached is not None:
        return cached
    categories = await db.expense_categories.find(
        {},
        {"_id": 0}
    ).sort("sort_order", 1).to_list(500)

    payload = {
        "categories": [
            _category_response(c)
            for c in categories
        ]
    }
    await set_app_cache("expenses_setup", payload, 60, "category_management")
    return payload


@api.post("/expenses/categories")
async def create_expense_category(
    body: ExpenseCategoryCreate,
    user=Depends(require_permission("expenses_manage_setup"))
):
    name = _clean_category_name(body.name)

    if not name:
        raise HTTPException(
            status_code=400,
            detail="Category name is required"
        )

    existing = await db.expense_categories.find_one({
        "name": {
            "$regex": f"^{name}$",
            "$options": "i"
        }
    })

    if existing:
        raise HTTPException(
            status_code=400,
            detail="Category already exists"
        )

    last = await db.expense_categories.find_one(
        {},
        sort=[("sort_order", -1)]
    )

    sort_order = (
        int(last.get("sort_order", 0)) + 1
        if last else 1
    )

    now = iso(now_utc())

    category = {
        "id": str(uuid.uuid4()),
        "name": name,
        "active": True,
        "sort_order": sort_order,
        "subcategories": [],
        "created_at": now,
        "updated_at": now,
    }

    await db.expense_categories.insert_one(
        category.copy()
    )
    await invalidate_app_cache_namespace("expenses_setup")

    return _category_response(category)


@api.put("/expenses/categories/{category_id}")
async def update_expense_category(
    category_id: str,
    body: ExpenseCategoryUpdate,
    user=Depends(require_permission("expenses_manage_setup"))
):
    category = await _find_expense_category(category_id)

    new_name = _clean_category_name(body.name)

    if not new_name:
        raise HTTPException(
            status_code=400,
            detail="Category name is required"
        )

    old_name = category["name"]

    if new_name.lower() != old_name.lower():
        duplicate = await db.expense_categories.find_one({
            "name": {
                "$regex": f"^{new_name}$",
                "$options": "i"
            },
            "id": {"$ne": category_id}
        })

        if duplicate:
            raise HTTPException(
                status_code=400,
                detail="Category already exists"
            )

    await db.expense_categories.update_one(
        {"id": category_id},
        {
            "$set": {
                "name": new_name,
                "updated_at": iso(now_utc())
            }
        }
    )

    if old_name != new_name:
        await db.expenses.update_many(
            {"category": old_name},
            {"$set": {"category": new_name}}
        )
        await invalidate_app_cache_namespace("expenses")
        await invalidate_app_cache_namespace("financial_reports")

        await db.recurring_expenses.update_many(
            {"category": old_name},
            {"$set": {"category": new_name}}
        )
        await invalidate_app_cache("expenses_setup", "recurring_expenses")
        await invalidate_app_cache_namespace("financial_reports")

    await invalidate_app_cache_namespace("expenses_setup")
    return await _find_expense_category(category_id)


@api.delete("/expenses/categories/{category_id}")
async def archive_expense_category(
    category_id: str,
    user=Depends(require_permission("expenses_manage_setup"))
):
    category = await _find_expense_category(category_id)

    if not category.get("active", True):
        raise HTTPException(
            status_code=400,
            detail="Category is already archived"
        )

    await db.expense_categories.update_one(
        {"id": category_id},
        {
            "$set": {
                "active": False,
                "updated_at": iso(now_utc())
            }
        }
    )
    await invalidate_app_cache_namespace("expenses_setup")

    return {
        "ok": True,
        "message": "Category archived"
    }


@api.post(
    "/expenses/categories/{category_id}/subcategories"
)
async def create_expense_subcategory(
    category_id: str,
    body: ExpenseSubcategoryCreate,
    user=Depends(require_permission("expenses_manage_setup"))
):
    category = await _find_expense_category(category_id)

    if not category.get("active", True):
        raise HTTPException(
            status_code=400,
            detail="Cannot modify an archived category"
        )

    name = _clean_category_name(body.name)

    if not name:
        raise HTTPException(
            status_code=400,
            detail="Sub-category name is required"
        )

    for sub in category.get("subcategories", []):
        if sub["name"].lower() == name.lower():
            raise HTTPException(
                status_code=400,
                detail="Sub-category already exists"
            )

    subcategory = {
        "id": str(uuid.uuid4()),
        "name": name,
        "active": True,
        "created_at": iso(now_utc()),
    }

    await db.expense_categories.update_one(
        {"id": category_id},
        {
            "$push": {
                "subcategories": subcategory
            },
            "$set": {
                "updated_at": iso(now_utc())
            }
        }
    )
    await invalidate_app_cache_namespace("expenses_setup")

    return subcategory


@api.put(
    "/expenses/categories/{category_id}/subcategories/{subcategory_id}"
)
async def update_expense_subcategory(
    category_id: str,
    subcategory_id: str,
    body: ExpenseSubcategoryUpdate,
    user=Depends(require_permission("expenses_manage_setup"))
):
    category = await _find_expense_category(category_id)

    new_name = _clean_category_name(body.name)

    if not new_name:
        raise HTTPException(
            status_code=400,
            detail="Sub-category name is required"
        )

    target = None

    for sub in category.get("subcategories", []):
        if sub["id"] == subcategory_id:
            target = sub
            break

    if not target:
        raise HTTPException(
            status_code=404,
            detail="Sub-category not found"
        )

    old_name = target["name"]

    await db.expense_categories.update_one(
        {
            "id": category_id,
            "subcategories.id": subcategory_id
        },
        {
            "$set": {
                "subcategories.$.name": new_name,
                "updated_at": iso(now_utc())
            }
        }
    )

    if old_name != new_name:
        await db.expenses.update_many(
            {
                "category": category["name"],
                "subcategory": old_name
            },
            {
                "$set": {
                    "subcategory": new_name
                }
            }
        )
        await invalidate_app_cache_namespace("expenses")
        await invalidate_app_cache_namespace("financial_reports")

        await db.recurring_expenses.update_many(
            {
                "category": category["name"],
                "subcategory": old_name
            },
            {
                "$set": {
                    "subcategory": new_name
                }
            }
        )
        await invalidate_app_cache("expenses_setup", "recurring_expenses")
        await invalidate_app_cache_namespace("financial_reports")

    await invalidate_app_cache_namespace("expenses_setup")
    return {
        "id": subcategory_id,
        "name": new_name,
        "active": target.get("active", True)
    }


@api.delete(
    "/expenses/categories/{category_id}/subcategories/{subcategory_id}"
)
async def archive_expense_subcategory(
    category_id: str,
    subcategory_id: str,
    user=Depends(require_permission("expenses_manage_setup"))
):
    category = await _find_expense_category(category_id)

    target = None

    for sub in category.get("subcategories", []):
        if sub["id"] == subcategory_id:
            target = sub
            break

    if not target:
        raise HTTPException(
            status_code=404,
            detail="Sub-category not found"
        )

    await db.expense_categories.update_one(
        {
            "id": category_id,
            "subcategories.id": subcategory_id
        },
        {
            "$set": {
                "subcategories.$.active": False,
                "updated_at": iso(now_utc())
            }
        }
    )
    await invalidate_app_cache_namespace("expenses_setup")

    return {
        "ok": True,
        "message": "Sub-category archived"
    }

# ---- Expenses ----
def _parse_date(d: Optional[str]) -> datetime:
    if not d:
        return now_utc()

    try:
        parsed = datetime.fromisoformat(d.replace("Z", "+00:00"))

        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=CLUB_TIMEZONE)

        return parsed.astimezone(timezone.utc)

    except Exception:
        parsed = datetime.strptime(d, "%Y-%m-%d")
        parsed = parsed.replace(tzinfo=CLUB_TIMEZONE)
        return parsed.astimezone(timezone.utc)
    
@api.get("/expenses")
async def list_expenses(
    start: Optional[str] = None, end: Optional[str] = None,
    category: Optional[str] = None, vendor_id: Optional[str] = None,
    payment_method: Optional[str] = None,
    user=Depends(require_permission("view_expenses")),
):
    q = {}
    if start or end:
        q["date"] = {}
        if start:
            q["date"]["$gte"] = iso(_parse_date(start))

        if end:
            end_date = date.fromisoformat(end) + timedelta(days=1)
            end_local = datetime.combine(
                end_date,
                datetime.min.time(),
                tzinfo=CLUB_TIMEZONE
            )
            q["date"]["$lt"] = iso(end_local.astimezone(timezone.utc))
    if category: q["category"] = category
    if vendor_id: q["vendor_id"] = vendor_id
    if payment_method: q["payment_method"] = payment_method
    # Cache each filter combination independently. MongoDB remains authoritative;
    # all expense mutations invalidate the complete expenses namespace.
    cache_fingerprint = hashlib.sha256(
        json.dumps(q, sort_keys=True, default=str, separators=(",", ":")).encode("utf-8")
    ).hexdigest()[:20]
    cache_name = f"list_{cache_fingerprint}"
    cached = await get_app_cache("expenses", cache_name)
    if cached is not None:
        return cached

    rows = await db.expenses.find(q, {"_id": 0}).sort("date", -1).to_list(5000)
    await set_app_cache("expenses", rows, 20, cache_name)
    return rows

@api.post("/expenses")
async def create_expense(body: ExpenseIn, user=Depends(require_permission("expenses_create"))):
    doc = {
        "id": str(uuid.uuid4()),
        "date": iso(_parse_date(body.date)),
        "category": body.category,
        "subcategory": body.subcategory or "",
        "amount": float(body.amount),
        "payment_method": (body.payment_method or "cash").lower(),
        "vendor_id": body.vendor_id,
        "vendor_name": body.vendor_name or "",
        "notes": body.notes or "",
        "bill_url": body.bill_url or "",
        "recurring": bool(body.recurring),
        "recurring_frequency": body.recurring_frequency,
        "created_by": user["id"],
        "created_at": iso(now_utc()),
    }
    await db.expenses.insert_one(doc.copy())
    await invalidate_app_cache_namespace("expenses")
    await invalidate_app_cache_namespace("financial_reports")
    return {k: v for k, v in doc.items() if k != "_id"}

@api.put("/expenses/{expense_id}")
async def update_expense(expense_id: str, body: ExpenseUpdate, user=Depends(require_permission("expenses_edit"))):
    update = {k: v for k, v in body.model_dump().items() if v is not None}
    if "date" in update:
        update["date"] = iso(_parse_date(update["date"]))
    if not update:
        raise HTTPException(status_code=400, detail="No fields to update")
    res = await db.expenses.update_one({"id": expense_id}, {"$set": update})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Expense not found")
    await invalidate_app_cache_namespace("expenses")
    await invalidate_app_cache_namespace("financial_reports")
    return await db.expenses.find_one({"id": expense_id}, {"_id": 0})

@api.delete("/expenses/{expense_id}")
async def delete_expense(expense_id: str, user=Depends(require_permission("expenses_delete"))):
    res = await db.expenses.delete_one({"id": expense_id})
    if res.deleted_count:
        await invalidate_app_cache_namespace("expenses")
        await invalidate_app_cache_namespace("financial_reports")
    return {"deleted": res.deleted_count}

# ---- Vendors ----
@api.get("/vendors")
async def list_vendors(user=Depends(require_permission("view_expenses"))):
    cached = await get_app_cache("expenses_setup", "vendors")
    if cached is not None:
        return cached
    rows = await db.vendors.find({}, {"_id": 0}).sort("name", 1).to_list(1000)
    await set_app_cache("expenses_setup", rows, 60, "vendors")
    return rows

@api.post("/vendors")
async def create_vendor(body: VendorIn, user=Depends(require_permission("expenses_manage_setup"))):
    doc = {"id": str(uuid.uuid4()), **body.model_dump(), "created_at": iso(now_utc())}
    await db.vendors.insert_one(doc.copy())
    await invalidate_app_cache("expenses_setup", "vendors")
    return {k: v for k, v in doc.items() if k != "_id"}

@api.put("/vendors/{vendor_id}")
async def update_vendor(vendor_id: str, body: VendorIn, user=Depends(require_permission("expenses_manage_setup"))):
    res = await db.vendors.update_one({"id": vendor_id}, {"$set": body.model_dump()})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Vendor not found")
    await invalidate_app_cache("expenses_setup", "vendors")
    return await db.vendors.find_one({"id": vendor_id}, {"_id": 0})

@api.delete("/vendors/{vendor_id}")
async def delete_vendor(vendor_id: str, user=Depends(require_permission("expenses_manage_setup"))):
    res = await db.vendors.delete_one({"id": vendor_id})
    if res.deleted_count:
        await invalidate_app_cache("expenses_setup", "vendors")
    return {"deleted": res.deleted_count}

# ---- Recurring Expenses ----
def _compute_next_run(freq: str, day_of_month: int, base: datetime) -> datetime:
    if freq == "weekly":
        return base + timedelta(days=7)
    if freq == "yearly":
        try:
            return base.replace(year=base.year + 1)
        except ValueError:
            return base + timedelta(days=365)
    # monthly (default)
    year, month = base.year, base.month + 1
    if month > 12:
        month = 1; year += 1
    try:
        return base.replace(year=year, month=month, day=min(day_of_month, 28))
    except ValueError:
        return base + timedelta(days=30)

@api.get("/recurring-expenses")
async def list_recurring(user=Depends(require_permission("view_expenses"))):
    cached = await get_app_cache("expenses_setup", "recurring_expenses")
    if cached is not None:
        return cached
    rows = await db.recurring_expenses.find({}, {"_id": 0}).sort("name", 1).to_list(500)
    await set_app_cache("expenses_setup", rows, 60, "recurring_expenses")
    return rows

@api.post("/recurring-expenses")
async def create_recurring(body: RecurringIn, user=Depends(require_permission("expenses_manage_setup"))):
    now = now_utc()
    next_run = now.replace(day=min(body.day_of_month, 28))
    if next_run < now:
        next_run = _compute_next_run(body.frequency, body.day_of_month, now)
    doc = {
        "id": str(uuid.uuid4()),
        **body.model_dump(),
        "next_run": iso(next_run),
        "last_generated": None,
        "created_at": iso(now),
    }
    await db.recurring_expenses.insert_one(doc.copy())
    await invalidate_app_cache("expenses_setup", "recurring_expenses")
    await invalidate_app_cache_namespace("financial_reports")
    return {k: v for k, v in doc.items() if k != "_id"}

@api.put("/recurring-expenses/{rec_id}")
async def update_recurring(rec_id: str, body: RecurringIn, user=Depends(require_permission("expenses_manage_setup"))):
    res = await db.recurring_expenses.update_one({"id": rec_id}, {"$set": body.model_dump()})
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Not found")
    await invalidate_app_cache("expenses_setup", "recurring_expenses")
    await invalidate_app_cache_namespace("financial_reports")
    return await db.recurring_expenses.find_one({"id": rec_id}, {"_id": 0})

@api.delete("/recurring-expenses/{rec_id}")
async def delete_recurring(rec_id: str, user=Depends(require_permission("expenses_manage_setup"))):
    res = await db.recurring_expenses.delete_one({"id": rec_id})
    if res.deleted_count:
        await invalidate_app_cache("expenses_setup", "recurring_expenses")
        await invalidate_app_cache_namespace("financial_reports")
    return {"deleted": res.deleted_count}

@api.post("/recurring-expenses/run-due")
async def run_due_recurring(user=Depends(require_permission("expenses_manage_setup"))):
    """Generate expenses for all due recurring items."""
    now = now_utc()
    due = await db.recurring_expenses.find({"active": True, "next_run": {"$lte": iso(now)}}, {"_id": 0}).to_list(500)
    generated = 0
    for r in due:
        exp = {
            "id": str(uuid.uuid4()),
            "date": iso(now),
            "category": r["category"],
            "subcategory": r.get("subcategory") or "",
            "amount": float(r["amount"]),
            "payment_method": r.get("payment_method", "cash"),
            "vendor_id": r.get("vendor_id"),
            "vendor_name": r.get("vendor_name", ""),
            "notes": f"(Auto) {r.get('notes','')}",
            "bill_url": "",
            "recurring": True,
            "recurring_frequency": r["frequency"],
            "created_by": user["id"],
            "created_at": iso(now),
            "recurring_source": r["id"],
        }
        await db.expenses.insert_one(exp.copy())
        next_run = _compute_next_run(r["frequency"], r.get("day_of_month", 1), now)
        await db.recurring_expenses.update_one(
            {"id": r["id"]}, {"$set": {"last_generated": iso(now), "next_run": iso(next_run)}}
        )
        generated += 1
    if generated:
        await invalidate_app_cache("expenses_setup", "recurring_expenses")
        await invalidate_app_cache_namespace("financial_reports")
        await invalidate_app_cache_namespace("expenses")
        await invalidate_app_cache_namespace("financial_reports")
    return {"generated": generated}

# ---- Financial Report endpoints ----
def _period_range(period: str, start: Optional[str] = None, end: Optional[str] = None):
    def parse_start(value: str) -> datetime:
        if len(value) == 10:
            local_dt = datetime.combine(
                date.fromisoformat(value),
                datetime.min.time(),
                tzinfo=CLUB_TIMEZONE
            )
            return local_dt.astimezone(timezone.utc)

        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))

        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CLUB_TIMEZONE)

        return dt.astimezone(timezone.utc)

    def parse_end(value: str) -> datetime:
        if len(value) == 10:
            next_day = date.fromisoformat(value) + timedelta(days=1)

            local_dt = datetime.combine(
                next_day,
                datetime.min.time(),
                tzinfo=CLUB_TIMEZONE
            )
            return local_dt.astimezone(timezone.utc)

        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))

        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=CLUB_TIMEZONE)

        return dt.astimezone(timezone.utc)

    if start or end:
        d_start = parse_start(start) if start else datetime.min.replace(tzinfo=timezone.utc)
        d_end = parse_end(end) if end else now_utc()

        if d_start >= d_end:
            raise HTTPException(
                status_code=400,
                detail="End date must be after start date"
            )

        return d_start, d_end

    if period == "yesterday":
        yesterday = local_now().date() - timedelta(days=1)
        return local_day_range(yesterday)

    if period == "weekly":
        now = now_utc()
        return now - timedelta(days=7), now

    if period == "monthly":
        now = now_utc()
        return now - timedelta(days=30), now

    return local_day_range()

@api.get("/reports/pnl")
async def profit_and_loss(period: str = "monthly", start: Optional[str] = None, end: Optional[str] = None, user=Depends(require_permission("view_profit"))):
    d_start, d_end = _period_range(period, start, end)
    report_cache_name = _credit_cache_name("pnl", period, iso(d_start), iso(d_end))
    cached_report = await get_app_cache("financial_reports", report_cache_name)
    if cached_report is not None:
        return cached_report
    # Revenue = completed sessions in range
    sessions = await db.sessions.find(
        {"status": "completed", "ended_at": {"$gte": iso(d_start), "$lt": iso(d_end)}},
        {"_id": 0, "id": 1, "table_amount": 1, "snacks_amount": 1},
    ).to_list(10000)
    table_revenue = round(sum(s.get("table_amount", 0) for s in sessions), 2)
    snack_revenue = round(sum(s.get("snacks_amount", 0) for s in sessions), 2)
    food_orders = await db.food_orders.find(
        {
            "status": "completed",
            "paid_at": {
                "$gte": iso(d_start),
                "$lt": iso(d_end)
            }
        },
        {"_id": 0, "id": 1, "billing_type": 1, "final_total": 1, "total": 1},
    ).to_list(10000)

    session_payments = await db.payments.find(
        {
            "session_id": {"$in": [x.get("id") for x in sessions if x.get("id")]},
            "source_type": {"$ne": "customer_credit_payment"},
            "created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}
        },
        {"_id": 0, "amount": 1}
    ).to_list(10000)
    table_revenue = round(sum(float(p.get("amount", 0)) for p in session_payments), 2)

    food_only_revenue = round(
        sum(
            float(
                o.get(
                    "final_total",
                    o.get("total", 0)
                )
            )
            for o in food_orders if o.get("billing_type") != "credit"
        ),
        2
    )

    membership_payments = await db.payments.find(
        {
            "source_type": "membership",
            "created_at": {
                "$gte": iso(d_start),
                "$lt": iso(d_end)
            }
        },
        {"_id": 0, "amount": 1}
    ).to_list(10000)
    membership_revenue = round(
        sum(float(p.get("amount", 0)) for p in membership_payments),
        2
    )

    customer_credit_payments = await db.payments.find(
        {
            "source_type": "customer_credit_payment",
            "created_at": {"$gte": iso(d_start), "$lt": iso(d_end)}
        },
        {"_id": 0, "amount": 1}
    ).to_list(10000)
    customer_credit_revenue = round(sum(float(p.get("amount", 0)) for p in customer_credit_payments), 2)

    gross_revenue = round(
        table_revenue + food_only_revenue + membership_revenue + customer_credit_revenue,
        2
    )
    # Expenses in range
    exps = await db.expenses.find(
        {"date": {"$gte": iso(d_start), "$lt": iso(d_end)}},
        {"_id": 0, "amount": 1, "category": 1},
    ).to_list(10000)
    total_expenses = round(sum(e.get("amount", 0) for e in exps), 2)
    net_profit = round(gross_revenue - total_expenses, 2)
    margin = round((net_profit / gross_revenue * 100), 2) if gross_revenue > 0 else 0.0
    # Expense breakdown by category
    by_cat = {}
    for e in exps:
        c = e.get("category", "Miscellaneous")
        by_cat[c] = by_cat.get(c, 0) + float(e.get("amount", 0))
    expense_breakdown = sorted(
        [{"category": k, "amount": round(v, 2)} for k, v in by_cat.items()],
        key=lambda x: -x["amount"],
    )
    # Monthly trend (last 6 months) — use club-local month boundaries.
    # Fetch each collection once for the complete trend window instead of
    # issuing five sequential queries for every month.
    trend = []
    current_local = local_now()
    current_month_index = current_local.year * 12 + current_local.month - 1
    trend_months = []

    for i in range(5, -1, -1):
        month_index = current_month_index - i
        year = month_index // 12
        month = (month_index % 12) + 1
        month_start_local = datetime(year, month, 1, 0, 0, 0, tzinfo=CLUB_TIMEZONE)
        next_month_index = month_index + 1
        next_year = next_month_index // 12
        next_month = (next_month_index % 12) + 1
        month_end_local = datetime(next_year, next_month, 1, 0, 0, 0, tzinfo=CLUB_TIMEZONE)
        if i == 0:
            month_end_local = current_local
        month_start_utc = month_start_local.astimezone(timezone.utc)
        month_end_utc = month_end_local.astimezone(timezone.utc)
        trend_months.append({
            "month": month_start_local.strftime("%b"),
            "start": iso(month_start_utc),
            "end": iso(month_end_utc),
            "session_ids": set(),
            "revenue": 0.0,
            "expenses": 0.0,
        })

    trend_start = trend_months[0]["start"]
    trend_end = trend_months[-1]["end"]
    trend_sessions = await db.sessions.find(
        {
            "status": "completed",
            "ended_at": {"$gte": trend_start, "$lt": trend_end},
        },
        {"_id": 0, "id": 1, "ended_at": 1},
    ).to_list(30000)
    trend_expenses = await db.expenses.find(
        {"date": {"$gte": trend_start, "$lt": trend_end}},
        {"_id": 0, "date": 1, "amount": 1},
    ).to_list(30000)
    trend_membership_payments = await db.payments.find(
        {
            "source_type": "membership",
            "created_at": {"$gte": trend_start, "$lt": trend_end},
        },
        {"_id": 0, "created_at": 1, "amount": 1},
    ).to_list(30000)
    trend_credit_payments = await db.payments.find(
        {
            "source_type": "customer_credit_payment",
            "created_at": {"$gte": trend_start, "$lt": trend_end},
        },
        {"_id": 0, "created_at": 1, "amount": 1},
    ).to_list(60000)

    for month_data in trend_months:
        month_data["session_ids"] = {
            row.get("id") for row in trend_sessions
            if row.get("id") and month_data["start"] <= row.get("ended_at", "") < month_data["end"]
        }
        month_data["revenue"] += sum(
            float(row.get("amount", 0)) for row in trend_membership_payments
            if month_data["start"] <= row.get("created_at", "") < month_data["end"]
        )
        month_data["revenue"] += sum(
            float(row.get("amount", 0)) for row in trend_credit_payments
            if month_data["start"] <= row.get("created_at", "") < month_data["end"]
        )
        month_data["expenses"] = sum(
            float(row.get("amount", 0)) for row in trend_expenses
            if month_data["start"] <= row.get("date", "") < month_data["end"]
        )

    all_trend_session_ids = [
        session_id
        for month_data in trend_months
        for session_id in month_data["session_ids"]
    ]
    if all_trend_session_ids:
        trend_session_payments = await db.payments.find(
            {
                "session_id": {"$in": all_trend_session_ids},
                "source_type": {"$ne": "customer_credit_payment"},
                "status": {"$nin": ["reversed", "superseded", "void"]},
                "created_at": {"$gte": trend_start, "$lt": trend_end},
            },
            {"_id": 0, "session_id": 1, "created_at": 1, "amount": 1},
        ).to_list(60000)
        for month_data in trend_months:
            month_data["revenue"] += sum(
                float(row.get("amount", 0)) for row in trend_session_payments
                if row.get("session_id") in month_data["session_ids"]
                and month_data["start"] <= row.get("created_at", "") < month_data["end"]
            )

    for month_data in trend_months:
        revenue = month_data["revenue"]
        expenses = month_data["expenses"]
        trend.append({
            "month": month_data["month"],
            "revenue": round(revenue, 2),
            "expenses": round(expenses, 2),
            "profit": round(revenue - expenses, 2),
        })
    response = {
        "period": period,
        "start": iso(d_start), "end": iso(d_end),
        "table_revenue": table_revenue,
        "food_only_revenue": food_only_revenue,
        "food_only_orders": len(food_orders),
        "snack_revenue": snack_revenue,
        "membership_revenue": membership_revenue,
        "customer_credit_revenue": customer_credit_revenue,
        "other_income": 0.0,
        "gross_revenue": gross_revenue,
        "total_expenses": total_expenses,
        "net_profit": net_profit,
        "margin_percent": margin,
        "expense_breakdown": expense_breakdown,
        "revenue_sources": [
            {"name": "Table", "value": table_revenue},
            {"name": "Snacks", "value": snack_revenue},
            {"name": "Memberships", "value": membership_revenue},
            {"name": "Customer Credit Payments", "value": customer_credit_revenue},
        ],
        "monthly_trend": trend,
    }
    await set_app_cache("financial_reports", response, 60, report_cache_name)
    return response


@api.get("/reports/expenses")
async def report_expenses(period: str = "monthly", start: Optional[str] = None, end: Optional[str] = None, user=Depends(require_permission("view_expenses"))):
    d_start, d_end = _period_range(period, start, end)
    report_cache_name = _credit_cache_name(period, iso(d_start), iso(d_end))
    cached_report = await get_app_cache("financial_reports", report_cache_name)
    if cached_report is not None:
        return cached_report
    exps = await db.expenses.find(
    {
        "date": {
            "$gte": iso(d_start),
            "$lt": iso(d_end)
        }
    },
    {"_id": 0}
).sort("date", -1).to_list(10000)

    total = round(sum(e.get("amount", 0) for e in exps), 2)
    # by category
    by_cat = {}
    for e in exps:
        c = e.get("category", "Misc")
        by_cat[c] = by_cat.get(c, 0) + float(e.get("amount", 0))
    by_category = sorted([{"category": k, "amount": round(v, 2)} for k, v in by_cat.items()], key=lambda x: -x["amount"])
    # by vendor
    by_v = {}
    for e in exps:
        v = e.get("vendor_name") or "Unassigned"
        by_v[v] = by_v.get(v, 0) + float(e.get("amount", 0))
    vendor_spending = sorted([{"vendor": k, "amount": round(v, 2)} for k, v in by_v.items()], key=lambda x: -x["amount"])[:10]
    # Monthly trend (6 months) — one range query, grouped using the same
    # club-local month boundaries as the previous per-month queries.
    trend = []
    current_local = local_now()
    current_month_index = current_local.year * 12 + current_local.month - 1
    trend_months = []
    for i in range(5, -1, -1):
        month_index = current_month_index - i
        year = month_index // 12
        month = (month_index % 12) + 1
        month_start_local = datetime(year, month, 1, tzinfo=CLUB_TIMEZONE)
        next_month_index = month_index + 1
        next_year = next_month_index // 12
        next_month = (next_month_index % 12) + 1
        month_end_local = datetime(next_year, next_month, 1, tzinfo=CLUB_TIMEZONE)
        if i == 0:
            month_end_local = current_local
        trend_months.append({
            "month": month_start_local.strftime("%b"),
            "start": iso(month_start_local.astimezone(timezone.utc)),
            "end": iso(month_end_local.astimezone(timezone.utc)),
        })

    trend_expenses = await db.expenses.find(
        {
            "date": {
                "$gte": trend_months[0]["start"],
                "$lt": trend_months[-1]["end"],
            }
        },
        {"_id": 0, "date": 1, "amount": 1},
    ).to_list(30000)
    for month_data in trend_months:
        amount = sum(
            float(row.get("amount", 0)) for row in trend_expenses
            if month_data["start"] <= row.get("date", "") < month_data["end"]
        )
        trend.append({"month": month_data["month"], "amount": round(amount, 2)})
    # Largest
    largest = sorted(exps, key=lambda x: -float(x.get("amount", 0)))[:10]
    # Recurring
    recurring = await db.recurring_expenses.find({"active": True}, {"_id": 0}).to_list(200)
    response = {
        "period": period, "start": iso(d_start), "end": iso(d_end),
        "total": total,
        "count": len(exps),
        "by_category": by_category,
        "vendor_spending": vendor_spending,
        "monthly_trend": trend,
        "largest": largest,
        "recurring": recurring,
        "expenses": exps,
    }
    await set_app_cache("financial_reports", response, 45, report_cache_name)
    return response

@api.get("/reports/payments")
async def report_payments(
    period: str = "monthly",
    start: Optional[str] = None,
    end: Optional[str] = None,
    user=Depends(require_permission("view_revenue"))
):
    d_start, d_end = _period_range(period, start, end)
    report_cache_name = _credit_cache_name("payments", period, iso(d_start), iso(d_end))
    cached_report = await get_app_cache("financial_reports", report_cache_name)
    if cached_report is not None:
        return cached_report

    # Fetch both payment groups in one date-bounded, sorted query, then split
    # in memory. Preserve the existing response ordering (regular payments
    # first, customer-credit repayments appended after Food Only rows).
    payment_rows = await db.payments.find(
        {
            "created_at": {
                "$gte": iso(d_start),
                "$lt": iso(d_end)
            },
            "status": {"$nin": ["reversed", "superseded", "void"]},
        },
        {"_id": 0}
    ).sort("created_at", -1).to_list(20000)
    payments = [
        row for row in payment_rows
        if row.get("source_type") != "customer_credit_payment"
    ]
    # Include actual customer-credit repayments. Credit invoices themselves are not payments.
    credit_payments = [
        row for row in payment_rows
        if row.get("source_type") == "customer_credit_payment"
    ]
    for payment in credit_payments:
        payment["table_number"] = "Customer Credit"
        payment["customer_name"] = payment.get("customer_name") or "Customer"
        payment["payment_type"] = "Customer credit repayment"

    # Include Food Only payments
    food_orders = await db.food_orders.find(
        {
            "status": "completed",
            "paid_at": {
                "$gte": iso(d_start),
                "$lt": iso(d_end)
            }
        },
        {"_id": 0}
    ).sort("paid_at", -1).to_list(10000)

    # Add Food Only payments
    for order in food_orders:
        if order.get("billing_type") == "credit":
            continue
        payments.append(
            {
                "id": f"food-{order['id']}",
                "food_order_id": order["id"],
                "invoice_no": f"FOOD-{order['id'][:6].upper()}",
                "amount": float(
                    order.get(
                        "final_total",
                        order.get("total", 0)
                    )
                ),
                "method": (
                    order.get("payment_method")
                    or "cash"
                ).lower(),
                "table_number": "Food Only",
                "customer_name": order.get(
                    "customer_name",
                    ""
                ),
                "created_at": order.get(
                    "paid_at",
                    order.get("created_at")
                ),
            }
        )

    payments.extend(credit_payments)

    # Calculate payment totals
    by_method = {
        m: 0.0 for m in PAYMENT_METHODS
    }

    for p in payments:
        method = (
            p.get("method") or "cash"
        ).lower()

        if method not in by_method:
            by_method[method] = 0.0

        by_method[method] += float(
            p.get("amount", 0)
        )

    total = round(
        sum(
            float(p.get("amount", 0))
            for p in payments
        ),
        2
    )

    response = {
        "period": period,
        "start": iso(d_start),
        "end": iso(d_end),
        "total": total,
        "by_method": {
            k: round(v, 2)
            for k, v in by_method.items()
        },
        "payments": payments,
    }
    await set_app_cache("financial_reports", response, 60, report_cache_name)
    return response


# ---- Club info ----
@api.get("/club")
async def club_info():
    return {"name": CLUB_NAME}

@api.get("/")
async def root():
    return {"message": "Sadda Adda Snooker API", "club": CLUB_NAME}


@api.get("/health/redis")
async def redis_health():
    """Report Redis connectivity without making Redis a startup dependency."""
    if not REDIS_URL:
        return {"service": "redis", "status": "disabled", "configured": False}

    if redis_client is None:
        return {"service": "redis", "status": redis_status, "configured": True}

    try:
        await asyncio.wait_for(redis_client.ping(), timeout=3)
        return {"service": "redis", "status": "connected", "configured": True}
    except Exception:
        logger.warning("Redis health check failed", exc_info=True)
        return {"service": "redis", "status": "unavailable", "configured": True}


app.include_router(api)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=False,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# ---- Seed ----
async def seed():
    await db.users.create_index("email", unique=True)
    await db.tables.create_index("table_number", unique=True)
    await db.tables.create_index("id", unique=True)

    admin_email = os.environ.get("ADMIN_EMAIL", "Saddaaddagamingstation@gmail.com")
    admin_pw = os.environ.get("ADMIN_PASSWORD", "0nv821bhx79qf")
    if not await db.users.find_one({"email": admin_email}):
        await db.users.insert_one({
            "id": str(uuid.uuid4()),    
            "name": "Admin",
            "email": admin_email,
            "password_hash": hash_password(admin_pw),
            "role": "admin",
            "created_at": iso(now_utc()),
        })
        logger.info(f"Seeded admin: {admin_email}")
    staff_email = os.environ.get("STAFF_EMAIL", "staff@snooker.com")
    staff_pw = os.environ.get("STAFF_PASSWORD", "staff123")
    if not await db.users.find_one({"email": staff_email}):
        await db.users.insert_one({
            "id": str(uuid.uuid4()),
            "name": "Staff",
            "email": staff_email,
            "password_hash": hash_password(staff_pw),
            "role": "staff",
            "permissions": DEFAULT_STAFF_PERMISSIONS.copy(),
            "created_at": iso(now_utc()),
        })
        logger.info(f"Seeded staff: {staff_email}")

    # One-time migration: reset every existing staff account to the new read-only defaults.
    # The marker prevents subsequent server restarts from overwriting admin-customized grants.
    reset_marker = await db.settings.find_one({"key": "staff_permissions_reset_v2"})
    if not reset_marker:
        await db.users.update_many(
            {"role": "staff"},
            {"$set": {"permissions": DEFAULT_STAFF_PERMISSIONS.copy()}},
        )
        await db.settings.update_one(
            {"key": "staff_permissions_reset_v2"},
            {"$set": {"key": "staff_permissions_reset_v2", "completed_at": iso(now_utc())}},
            upsert=True,
        )

    # Indexes
    await db.expenses.create_index("date")
    await db.expenses.create_index("category")

    await db.payments.create_index("created_at")
    await db.payments.create_index("session_id")
    # One initial purchase payment per membership. Existing session payments
    # are unaffected because they do not have source_type="membership".
    await db.payments.create_index(
        [("source_type", 1), ("source_id", 1)],
        unique=True,
        partialFilterExpression={"source_type": "membership"}
    )

    await db.vendors.create_index("name")

    # Auth
    await db.users.create_index("id")

    # Sessions
    await db.sessions.create_index(
        [("status", 1), ("ended_at", -1)]
    )
    await db.sessions.create_index("start_time")
    await db.sessions.create_index("table_id")
    await db.sessions.create_index("membership_id")
    await db.memberships.create_index("id", unique=True)
    await db.memberships.create_index("status")
    await _ensure_membership_packages()
    await db.membership_packages.create_index("id", unique=True)

    # Food orders
    await db.food_orders.create_index(
        [("status", 1), ("paid_at", -1)]
    )
 
    await ensure_expense_categories()

    if await db.tables.count_documents({}) == 0:
        defaults = [
            {"id": str(uuid.uuid4()), "table_number": "T1", "table_name": "Champion's Cue", "hourly_rate": 300, "status": "available"},
            {"id": str(uuid.uuid4()), "table_number": "T2", "table_name": "Velvet Green", "hourly_rate": 300, "status": "available"},
            {"id": str(uuid.uuid4()), "table_number": "T3", "table_name": "Black Diamond", "hourly_rate": 400, "status": "available"},
            {"id": str(uuid.uuid4()), "table_number": "T4", "table_name": "Royal Pocket", "hourly_rate": 500, "status": "available"},
            {"id": str(uuid.uuid4()), "table_number": "T5", "table_name": "Pro Arena", "hourly_rate": 600, "status": "maintenance"},
        ]
        for t in defaults:
            t["created_at"] = iso(now_utc())
        await db.tables.insert_many(defaults)
        logger.info("Seeded default tables")

_ps5_no_show_task = None
_ps5_reservation_cutoff_task = None

async def _ps5_no_show_worker():
    while True:
        try:
            await _ps5_mark_no_shows()
        except Exception:
            logger.exception("PS5 no-show worker failed")
        await asyncio.sleep(30)


async def _ps5_reservation_cutoff_worker():
    """Close walk-in PS5 sessions exactly when the next reservation starts."""
    system_user = {"id": "system-ps5-reservation-cutoff", "name": "Automatic PS5 Reservation Cutoff"}
    while True:
        try:
            now = now_utc()
            due_sessions = await db.sessions.find({
                "status": "active", "game_type": "ps5",
                "ps5_auto_end_at": {"$lte": iso(now), "$ne": None},
            }, {"_id": 0, "id": 1, "table_id": 1, "ps5_auto_end_booking_id": 1}).to_list(200)
            for row in due_sessions:
                session_id = row["id"]
                cutoff_booking = None
                if row.get("ps5_auto_end_booking_id"):
                    cutoff_booking = await db.ps5_bookings.find_one({
                        "id": row["ps5_auto_end_booking_id"], "status": "confirmed",
                    }, {"_id": 0})
                if not cutoff_booking:
                    next_booking = await db.ps5_bookings.find({
                        "table_id": row.get("table_id"), "status": "confirmed",
                        "start_at": {"$gt": iso(now)},
                    }, {"_id": 0}).sort("start_at", 1).to_list(1)
                    if not next_booking:
                        await db.sessions.update_one(
                            {"id": session_id, "status": "active"},
                            {"$set": {
                                "ps5_auto_end_at": None,
                                "ps5_auto_end_booking_id": None,
                                "ps5_auto_end_reason": None,
                                "ps5_auto_end_claimed": False,
                            }},
                        )
                        continue
                    cutoff_booking = next_booking[0]
                    revised_cutoff = _ps5_parse_datetime(cutoff_booking["start_at"])
                    await db.sessions.update_one(
                        {"id": session_id, "status": "active"},
                        {"$set": {
                            "ps5_auto_end_at": iso(revised_cutoff),
                            "ps5_auto_end_booking_id": cutoff_booking["id"],
                        }},
                    )
                    if revised_cutoff > now:
                        continue
                claim = await db.sessions.update_one(
                    {
                        "id": session_id, "status": "active",
                        "ps5_auto_end_at": {"$lte": iso(now), "$ne": None},
                        "$or": [
                            {"ps5_auto_end_claimed": {"$ne": True}},
                            {"ps5_auto_end_claimed_at": {"$lte": iso(now - timedelta(minutes=2))}},
                        ],
                    },
                    {"$set": {"ps5_auto_end_claimed": True, "ps5_auto_end_claimed_at": iso(now)}},
                )
                if not claim.modified_count:
                    continue
                try:
                    await end_session(
                        session_id,
                        SessionEnd(automatic_end=True, payment_notes="Automatically ended before upcoming PS5 reservation."),
                        user=system_user,
                    )
                    logger.info("Automatically ended PS5 session %s at reservation cutoff", session_id)
                except HTTPException as exc:
                    if exc.status_code != 400:
                        await db.sessions.update_one(
                            {"id": session_id, "status": "active"},
                            {"$set": {"ps5_auto_end_claimed": False}},
                        )
                    logger.warning("Could not automatically end PS5 session %s: %s", session_id, exc.detail)
                except Exception:
                    await db.sessions.update_one(
                        {"id": session_id, "status": "active"},
                        {"$set": {"ps5_auto_end_claimed": False}},
                    )
                    logger.exception("Automatic PS5 cutoff failed for session %s", session_id)
        except Exception:
            logger.exception("PS5 reservation cutoff worker failed")
        await asyncio.sleep(1)


@app.on_event("startup")
async def on_startup():
    global _ps5_no_show_task, _ps5_reservation_cutoff_task, _timer_alert_task, _staff_alert_redis_task
    await connect_redis()
    if redis_client is not None:
        _staff_alert_redis_task = asyncio.create_task(_staff_alert_redis_subscriber())
    await seed()
    await db.password_reset_tokens.create_index("token_hash", unique=True, name="idx_password_reset_token_hash")
    await db.password_reset_tokens.create_index("expires_at", expireAfterSeconds=0, name="ttl_password_reset_expiry")
    await ensure_performance_indexes()
    await db.customers.create_index("id", unique=True, name="idx_customers_id")
    await db.customers.create_index("customer_code", unique=True, name="idx_customers_code")
    # Migrate older display IDs (e.g. CUS-YYYYMMDD-XXXXXXXX) to C + 5 digits.
    # The internal UUID remains unchanged, so all ledger/session references stay valid.
    legacy_customers = db.customers.find(
        {"customer_code": {"$not": {"$regex": r"^C[0-9]{5}$"}}},
        {"_id": 0, "id": 1, "customer_code": 1},
    )
    async for legacy_customer in legacy_customers:
        for _ in range(30):
            new_code = f"C{secrets.randbelow(90000) + 10000}"
            if not await db.customers.find_one({"customer_code": new_code}, {"_id": 1}):
                changed = await db.customers.update_one(
                    {"id": legacy_customer["id"], "customer_code": legacy_customer.get("customer_code")},
                    {"$set": {"customer_code": new_code}},
                )
                if changed.modified_count:
                    break
    await db.customers.create_index([("name", 1), ("mobile", 1)], name="idx_customers_name_mobile")
    await db.customer_credit_invoices.create_index("id", unique=True, name="idx_credit_invoice_id")
    # Only real session IDs participate in this unique index. A sparse unique
    # index still indexes an explicitly stored null, which breaks Food Only
    # and opening-balance credit invoices that have no session.
    existing_credit_session_index = None
    async for index_info in db.customer_credit_invoices.list_indexes():
        if index_info.get("name") == "idx_credit_invoice_session":
            existing_credit_session_index = index_info
            break
    if existing_credit_session_index:
        index_options = existing_credit_session_index.get("partialFilterExpression")
        if index_options != {"session_id": {"$type": "string"}}:
            await db.customer_credit_invoices.drop_index("idx_credit_invoice_session")
    await db.customer_credit_invoices.create_index(
        "session_id",
        unique=True,
        partialFilterExpression={"session_id": {"$type": "string"}},
        name="idx_credit_invoice_session",
    )
    await db.customer_credit_invoices.create_index([("customer_id", 1), ("created_at", 1)], name="idx_credit_invoice_customer_date")
    await db.customer_ledger.create_index("id", unique=True, name="idx_customer_ledger_id")
    await db.customer_ledger.create_index("transaction_id", unique=True, name="idx_customer_ledger_transaction_id")
    await db.customer_ledger.create_index("idempotency_key", unique=True, sparse=True, name="idx_customer_ledger_idempotency")
    await db.customer_ledger.create_index([("customer_id", 1), ("created_at", -1)], name="idx_customer_ledger_customer_date")
    await db.timer_alerts.create_index("timer_block_id", unique=True)
    await db.timer_alerts.create_index("created_at")
    await db.push_subscriptions.create_index("endpoint", unique=True, name="idx_push_subscriptions_endpoint")
    await db.push_subscriptions.create_index("user_id", name="idx_push_subscriptions_user")
    await db.sessions.create_index(
        [("status", 1), ("session_ended_alert_sent", 1), ("ended_at", 1)],
        name="idx_recent_session_end_alerts",
    )
    await db.timer_alert_deliveries.create_index(
        [("alert_id", 1), ("user_id", 1)],
        unique=True,
    )
    _ps5_no_show_task = asyncio.create_task(_ps5_no_show_worker())
    _ps5_reservation_cutoff_task = asyncio.create_task(_ps5_reservation_cutoff_worker())
    _timer_alert_task = asyncio.create_task(_timer_alert_worker())


@app.on_event("shutdown")
async def on_shutdown():
    global _ps5_no_show_task, _ps5_reservation_cutoff_task, _timer_alert_task, _staff_alert_redis_task
    for task in (_ps5_no_show_task, _ps5_reservation_cutoff_task, _timer_alert_task, _staff_alert_redis_task):
        if task:
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
    await close_redis()
    client.close()
