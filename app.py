"""
CloudVault - Mini Cloud File Sharing System
Phase 4: Flask Backend + SQLite Database + Admin & User Authentication

NOTE:
- Uploaded file contents are stored on disk inside uploads/.
- File metadata, users, and approved emails are stored in SQLite (database.db).
- Passwords are securely hashed using Werkzeug (never stored in plain text).
- Sessions use HttpOnly, SameSite=Lax signed cookies via Flask session.
- Existing Phase 3 file-management APIs (/upload, /files, /download, /delete)
  are preserved and now protected by authentication.
- Frontend-backend integration for file storage (Phase 5+) is NOT modified here.
"""

import getpass
import os
import re
import secrets
import socket
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps

import click
from flask import (
    Flask,
    jsonify,
    redirect,
    render_template,
    request,
    send_file,
    session,
    url_for,
)
from flask_cors import CORS
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

# ---------------------------------------------------------------------------
# 1. Configuration
# ---------------------------------------------------------------------------

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_FOLDER = os.path.join(BASE_DIR, "uploads")
DATABASE_PATH = os.path.join(BASE_DIR, "database.db")
SECRET_KEY_PATH = os.path.join(BASE_DIR, ".secret_key")

# Allowed file extensions (lowercase, without leading dot)
ALLOWED_EXTENSIONS = {"pdf", "docx", "txt", "jpg", "jpeg", "png", "zip"}
PREVIEWABLE_EXTENSIONS = {"pdf", "jpg", "jpeg", "png", "txt"}
PREVIEW_MIME_TYPES = {
    "pdf": "application/pdf",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "txt": "text/plain; charset=utf-8",
}

# Upload & storage limits
MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024        # 20 MB maximum per file
MAX_REQUEST_SIZE_BYTES = 100 * 1024 * 1024    # 100 MB maximum per upload batch
STORAGE_QUOTA_BYTES = 500 * 1024 * 1024       # 500 MB default vault display quota

# Auth validation rules
MIN_PASSWORD_LENGTH = 8
EMAIL_REGEX = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")

# Ensure the uploads directory exists when the app starts
os.makedirs(UPLOAD_FOLDER, exist_ok=True)


def load_or_create_secret_key():
    """
    Load Flask's SECRET_KEY from the CLOUDVAULT_SECRET_KEY environment variable.
    For convenient local college demonstrations where no env var is set,
    generate a strong random key once and store it in a hidden local file
    (.secret_key, never exposed by any route).
    """
    env_key = os.environ.get("CLOUDVAULT_SECRET_KEY")
    if env_key:
        return env_key

    if os.path.isfile(SECRET_KEY_PATH):
        with open(SECRET_KEY_PATH, "r", encoding="utf-8") as key_file:
            existing = key_file.read().strip()
            if existing:
                return existing

    new_key = secrets.token_hex(32)
    with open(SECRET_KEY_PATH, "w", encoding="utf-8") as key_file:
        key_file.write(new_key)
    try:
        os.chmod(SECRET_KEY_PATH, 0o600)
    except OSError:
        pass
    return new_key


app = Flask(__name__)
app.config["SECRET_KEY"] = load_or_create_secret_key()
app.config["UPLOAD_FOLDER"] = UPLOAD_FOLDER
app.config["DATABASE_PATH"] = DATABASE_PATH
app.config["MAX_CONTENT_LENGTH"] = MAX_REQUEST_SIZE_BYTES

# Hardened cookie settings for Flask session-based authentication
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = os.environ.get("CLOUDVAULT_SECURE_COOKIE", "0") == "1"
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(hours=8)

def get_local_ip():
    """Return this machine's LAN IPv4 address for same-Wi-Fi access (fallback: 127.0.0.1)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            # Does not send network traffic; only picks the active outbound interface
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"


LOCAL_IP = get_local_ip()
ALLOWED_ORIGINS = [
    "http://127.0.0.1:5000",
    "http://localhost:5000",
]
if LOCAL_IP not in ("127.0.0.1", "0.0.0.0"):
    ALLOWED_ORIGINS.append(f"http://{LOCAL_IP}:5000")

# Restrict CORS to local and same-network origins when credentials are used
CORS(
    app,
    resources={
        r"/upload": {"origins": ALLOWED_ORIGINS},
        r"/files": {"origins": ALLOWED_ORIGINS},
        r"/storage": {"origins": ALLOWED_ORIGINS},
        r"/download/*": {"origins": ALLOWED_ORIGINS},
        r"/preview/*": {"origins": ALLOWED_ORIGINS},
        r"/share/*": {"origins": ALLOWED_ORIGINS},
        r"/delete/*": {"origins": ALLOWED_ORIGINS},
        r"/api/*": {"origins": ALLOWED_ORIGINS},
    },
    supports_credentials=True,
)


# ---------------------------------------------------------------------------
# 2. SQLite Database Helpers
# ---------------------------------------------------------------------------

def get_db_connection():
    """Open a connection to database.db with dictionary-like row access."""
    conn = sqlite3.connect(DATABASE_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db():
    """
    Initialize or extend database.db safely without deleting existing data.
    Tables:
    - files           (preserved from Phase 3)
    - users           (Phase 4: registered users & administrators)
    - approved_emails (Phase 4: admin-approved emails allowed to register)
    """
    os.makedirs(UPLOAD_FOLDER, exist_ok=True)
    with get_db_connection() as conn:
        # Preserved Phase 3 table (+ optional is_shared column for Shared Files tab)
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                original_filename TEXT NOT NULL,
                stored_filename TEXT NOT NULL UNIQUE,
                file_type TEXT NOT NULL,
                file_size INTEGER NOT NULL CHECK (file_size > 0),
                upload_date TEXT NOT NULL,
                is_shared INTEGER NOT NULL DEFAULT 0 CHECK (is_shared IN (0, 1))
            )
            """
        )
        # Safe non-destructive migration for existing Phase 3 databases
        file_cols = [row["name"] for row in conn.execute("PRAGMA table_info(files)").fetchall()]
        if "is_shared" not in file_cols:
            conn.execute(
                "ALTER TABLE files ADD COLUMN is_shared INTEGER NOT NULL DEFAULT 0 CHECK (is_shared IN (0, 1))"
            )

        # Phase 4: User & Admin accounts
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                full_name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
                is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
                created_at TEXT NOT NULL
            )
            """
        )

        # Phase 4: Admin-approved email allowlist for registration
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS approved_emails (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL UNIQUE,
                full_name TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
                added_by INTEGER,
                created_at TEXT NOT NULL,
                FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
            )
            """
        )
        conn.commit()


def serialize_file_row(row):
    """Convert a SQLite file row into a clean JSON-serializable dictionary."""
    ext = (row["file_type"] or "").lower()
    is_shared = bool(row["is_shared"]) if "is_shared" in row.keys() else False
    return {
        "id": row["id"],
        "original_filename": row["original_filename"],
        "stored_filename": row["stored_filename"],
        "filename": row["stored_filename"],  # Keeps Phase 2 key name compatible
        "file_type": row["file_type"],
        "file_size": row["file_size"],
        "upload_date": row["upload_date"],
        "is_shared": is_shared,
        "previewable": ext in PREVIEWABLE_EXTENSIONS,
        "download_url": f"/download/{row['stored_filename']}",
        "preview_url": (
            f"/preview/{row['stored_filename']}"
            if ext in PREVIEWABLE_EXTENSIONS
            else None
        ),
    }


def serialize_user_row(row):
    """Return safe user details (NEVER expose password_hash)."""
    return {
        "id": row["id"],
        "full_name": row["full_name"],
        "email": row["email"],
        "role": row["role"],
        "is_active": bool(row["is_active"]),
        "created_at": row["created_at"],
    }


def serialize_approved_row(row):
    """Convert an approved_emails + optional joined users row into JSON."""
    return {
        "id": row["id"],
        "email": row["email"],
        "full_name": row["full_name"] or "",
        "status": row["status"],
        "created_at": row["created_at"],
        "registered": row["user_id"] is not None,
        "user_role": row["user_role"] if row["user_id"] is not None else None,
        "user_active": bool(row["user_is_active"]) if row["user_id"] is not None else None,
    }


def admin_account_exists():
    """Return True if at least one administrator account exists in SQLite."""
    try:
        with get_db_connection() as conn:
            row = conn.execute(
                "SELECT id FROM users WHERE role = 'admin' LIMIT 1"
            ).fetchone()
            return row is not None
    except sqlite3.Error:
        return False


# ---------------------------------------------------------------------------
# 3. Validation, File Security & Auth Helpers
# ---------------------------------------------------------------------------

def utc_now_iso():
    """Return current UTC timestamp in ISO-8601 format."""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def normalize_email(raw_email):
    """Trim and lowercase an email address."""
    return (raw_email or "").strip().lower()


def is_valid_email(email):
    """Basic format check for email addresses."""
    return bool(email and len(email) <= 180 and EMAIL_REGEX.match(email))


def derive_name_from_email(email):
    """Generate a readable default name from an email prefix."""
    local = email.split("@", 1)[0]
    cleaned = re.sub(r"[._-]+", " ", local).strip()
    return cleaned.title() if cleaned else "User"


def get_file_extension(filename):
    """Return lowercase extension without the dot, or an empty string."""
    if not filename or "." not in filename:
        return ""
    return filename.rsplit(".", 1)[1].lower().strip()


def is_allowed_file(filename):
    """Check whether the filename ends with a supported extension."""
    return get_file_extension(filename) in ALLOWED_EXTENSIONS


def clean_original_filename(raw_name):
    """
    Keep the original filename readable for display/download while stripping
    any directory path segments and ASCII control characters.
    """
    base = raw_name.replace("\\", "/").split("/")[-1].strip()
    base = re.sub(r"[\x00-\x1f\x7f]+", "", base)
    if len(base) > 180:
        stem, dot, ext = base.rpartition(".")
        base = f"{stem[:170]}.{ext}" if dot else base[:180]
    return base or "untitled"


def build_safe_stored_filename(original_name):
    """
    Sanitize the uploaded filename using Werkzeug's secure_filename and add
    a short unique prefix to avoid overwriting existing files with the same name.
    """
    safe_name = secure_filename(original_name)
    if not safe_name or "." not in safe_name:
        ext = get_file_extension(original_name)
        safe_name = f"file.{ext}" if ext else "file"

    stem, ext = safe_name.rsplit(".", 1)
    stem = stem[:60] if stem else "file"
    unique_id = uuid.uuid4().hex[:8]
    return f"{unique_id}_{stem}.{ext.lower()}"


def resolve_safe_upload_path(filename):
    """
    Safely resolve a requested filename strictly inside UPLOAD_FOLDER.
    Returns the canonical absolute path if valid, otherwise None.
    Protects against path traversal (../, backslashes, null bytes, symlinks).
    """
    if not filename or "\x00" in filename:
        return None
    if "/" in filename or "\\" in filename or ".." in filename:
        return None
    if os.path.basename(filename) != filename:
        return None
    if filename.startswith("."):
        return None

    upload_root = os.path.realpath(UPLOAD_FOLDER)
    candidate_path = os.path.realpath(os.path.join(upload_root, filename))

    if not candidate_path.startswith(upload_root + os.sep):
        return None
    return candidate_path


def get_uploaded_file_size(file_storage):
    """Return exact byte size of an incoming FileStorage object safely."""
    stream = file_storage.stream
    current_pos = stream.tell()
    stream.seek(0, os.SEEK_END)
    size = stream.tell()
    stream.seek(current_pos)
    return size


def get_current_user():
    """
    Fetch the currently authenticated user directly from SQLite using the
    session's user_id. Verifies the user still exists and is active.
    """
    user_id = session.get("user_id")
    if not user_id:
        return None

    try:
        with get_db_connection() as conn:
            row = conn.execute(
                """
                SELECT id, full_name, email, role, is_active, created_at
                FROM users
                WHERE id = ?
                """,
                (user_id,),
            ).fetchone()
    except sqlite3.Error:
        return None

    if not row or not row["is_active"]:
        session.clear()
        return None
    return row


def is_api_request():
    """Return True when the incoming path expects a JSON API response."""
    return request.path.startswith(
        ("/api/", "/upload", "/files", "/storage", "/download/", "/preview/", "/share/", "/delete/")
    )


def login_required(view_func):
    """Protect routes so only authenticated, active users can access them."""
    @wraps(view_func)
    def wrapped(*args, **kwargs):
        user = get_current_user()
        if not user:
            if is_api_request():
                return (
                    jsonify({"success": False, "error": "Authentication required. Please log in."}),
                    401,
                )
            return redirect(url_for("login_page"))
        return view_func(*args, **kwargs)
    return wrapped


def admin_required(view_func):
    """Protect administrator routes so normal users are strictly blocked."""
    @wraps(view_func)
    def wrapped(*args, **kwargs):
        user = get_current_user()
        if not user:
            if is_api_request():
                return (
                    jsonify({"success": False, "error": "Administrator login required."}),
                    401,
                )
            return redirect(url_for("admin_login_page"))
        if user["role"] != "admin":
            if is_api_request():
                return (
                    jsonify({"success": False, "error": "Forbidden: administrator access only."}),
                    403,
                )
            return redirect(url_for("index_page"))
        return view_func(*args, **kwargs)
    return wrapped


def create_admin_account(full_name, email, password):
    """Safely create an administrator account in SQLite (hashes password)."""
    email = normalize_email(email)
    full_name = (full_name or "").strip() or "Administrator"

    if not is_valid_email(email):
        raise ValueError("Please provide a valid email address.")
    if len(password or "") < MIN_PASSWORD_LENGTH:
        raise ValueError(f"Password must be at least {MIN_PASSWORD_LENGTH} characters long.")

    password_hash = generate_password_hash(password)
    now = utc_now_iso()

    with get_db_connection() as conn:
        existing = conn.execute(
            "SELECT id, role FROM users WHERE email = ?", (email,)
        ).fetchone()
        if existing:
            raise ValueError(f"An account with email '{email}' already exists (role: {existing['role']}).")

        cursor = conn.execute(
            """
            INSERT INTO users (full_name, email, password_hash, role, is_active, created_at)
            VALUES (?, ?, ?, 'admin', 1, ?)
            """,
            (full_name, email, password_hash, now),
        )
        admin_id = cursor.lastrowid

        # Also record the admin email inside approved_emails for visibility
        conn.execute(
            """
            INSERT OR IGNORE INTO approved_emails (email, full_name, status, added_by, created_at)
            VALUES (?, ?, 'active', ?, ?)
            """,
            (email, full_name, admin_id, now),
        )
        conn.commit()
    return admin_id


# Initialize SQLite tables automatically when the module loads
init_db()


# ---------------------------------------------------------------------------
# 4. Safe CLI Command to Create the First Administrator Account
# ---------------------------------------------------------------------------

@app.cli.command("create-admin")
def create_admin_cli():
    """Interactively create the first CloudVault administrator account."""
    click.echo("=== CloudVault: Create Administrator Account ===")
    full_name = click.prompt("Full name", default="Administrator").strip()
    email = normalize_email(click.prompt("Admin email"))
    password = getpass.getpass(f"Password (min {MIN_PASSWORD_LENGTH} chars): ")
    confirm = getpass.getpass("Confirm password: ")

    if password != confirm:
        raise click.ClickException("Passwords do not match.")

    try:
        admin_id = create_admin_account(full_name, email, password)
    except ValueError as exc:
        raise click.ClickException(str(exc))

    click.echo(f"Administrator account created successfully (id={admin_id}, email={email}).")


# ---------------------------------------------------------------------------
# 5. Security Headers & JSON Error Handlers
# ---------------------------------------------------------------------------

@app.after_request
def add_security_headers(response):
    """Add basic HTTP security headers to every response."""
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    # Prevent authenticated API responses and pages from being cached in shared browsers
    if is_api_request() or request.path in ("/", "/index.html", "/admin.html", "/admin"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.errorhandler(RequestEntityTooLarge)
def handle_file_batch_too_large(_error):
    max_mb = MAX_REQUEST_SIZE_BYTES // (1024 * 1024)
    return (
        jsonify(
            {
                "success": False,
                "error": f"Upload request exceeds the {max_mb} MB batch limit.",
            }
        ),
        413,
    )


@app.errorhandler(404)
def handle_not_found(_error):
    return jsonify({"success": False, "error": "Resource not found."}), 404


@app.errorhandler(405)
def handle_method_not_allowed(_error):
    return jsonify({"success": False, "error": "HTTP method not allowed."}), 405


@app.errorhandler(500)
def handle_internal_error(_error):
    return jsonify({"success": False, "error": "Internal server error."}), 500


# ---------------------------------------------------------------------------
# 6. HTML Page Routes (Protected with Flask Session Auth)
# ---------------------------------------------------------------------------

@app.route("/", methods=["GET"])
def home():
    """Redirect unauthenticated visitors to login and logged-in users to dashboard."""
    if get_current_user():
        return redirect(url_for("index_page"))
    return redirect(url_for("login_page"))


@app.route("/index.html", methods=["GET"])
@login_required
def index_page():
    """Render the CloudVault user dashboard for authenticated users only."""
    return render_template("index.html")


@app.route("/login", methods=["GET"])
@app.route("/login.html", methods=["GET"])
def login_page():
    """Render the User Login page."""
    return render_template("login.html")


@app.route("/register", methods=["GET"])
@app.route("/register.html", methods=["GET"])
def register_page():
    """Render the User Registration page (approved emails only)."""
    return render_template("register.html")


@app.route("/admin-login", methods=["GET"])
@app.route("/admin-login.html", methods=["GET"])
def admin_login_page():
    """Render the separate Administrator Login page."""
    return render_template("admin-login.html")


@app.route("/admin", methods=["GET"])
@app.route("/admin.html", methods=["GET"])
@admin_required
def admin_page():
    """Render the Admin Dashboard (strictly restricted to role='admin')."""
    return render_template("admin.html")


# ---------------------------------------------------------------------------
# 7. Authentication API Endpoints
# ---------------------------------------------------------------------------

@app.route("/api/auth/register", methods=["POST"])
def api_register():
    """
    Register a normal user account ONLY if the email exists in approved_emails
    with status='active'. Hashes passwords with Werkzeug before storing.
    """
    data = request.get_json(silent=True) or {}
    full_name = (data.get("full_name") or "").strip()
    email = normalize_email(data.get("email"))
    password = data.get("password") or ""
    confirm_password = data.get("confirm_password")

    if not is_valid_email(email):
        return jsonify({"success": False, "error": "Please enter a valid email address."}), 400
    if len(password) < MIN_PASSWORD_LENGTH:
        return (
            jsonify(
                {
                    "success": False,
                    "error": f"Password must be at least {MIN_PASSWORD_LENGTH} characters long.",
                }
            ),
            400,
        )
    if confirm_password is not None and password != confirm_password:
        return jsonify({"success": False, "error": "Passwords do not match."}), 400

    try:
        with get_db_connection() as conn:
            approved = conn.execute(
                """
                SELECT id, email, full_name, status
                FROM approved_emails
                WHERE email = ?
                """,
                (email,),
            ).fetchone()

            if not approved:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "This email is not approved for registration. Contact your administrator.",
                        }
                    ),
                    403,
                )

            if approved["status"] != "active":
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "This approved email is currently inactive. Contact your administrator.",
                        }
                    ),
                    403,
                )

            existing_user = conn.execute(
                "SELECT id FROM users WHERE email = ?", (email,)
            ).fetchone()
            if existing_user:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "An account with this email is already registered. Please sign in.",
                        }
                    ),
                    409,
                )

            final_name = full_name or approved["full_name"] or derive_name_from_email(email)
            password_hash = generate_password_hash(password)
            cursor = conn.execute(
                """
                INSERT INTO users (full_name, email, password_hash, role, is_active, created_at)
                VALUES (?, ?, ?, 'user', 1, ?)
                """,
                (final_name, email, password_hash, utc_now_iso()),
            )
            conn.commit()
            user_row = conn.execute(
                "SELECT id, full_name, email, role, is_active, created_at FROM users WHERE id = ?",
                (cursor.lastrowid,),
            ).fetchone()
    except sqlite3.IntegrityError:
        return (
            jsonify({"success": False, "error": "An account with this email already exists."}),
            409,
        )
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    return (
        jsonify(
            {
                "success": True,
                "message": "Account registered successfully. You can now sign in.",
                "user": serialize_user_row(user_row),
            }
        ),
        201,
    )


@app.route("/api/auth/login", methods=["POST"])
def api_login():
    """Authenticate an active user (or admin) and start a Flask session."""
    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    password = data.get("password") or ""

    if not is_valid_email(email) or not password:
        return jsonify({"success": False, "error": "Please enter both a valid email and password."}), 400

    try:
        with get_db_connection() as conn:
            user = conn.execute(
                """
                SELECT id, full_name, email, password_hash, role, is_active, created_at
                FROM users
                WHERE email = ?
                """,
                (email,),
            ).fetchone()
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"success": False, "error": "Invalid email address or password."}), 401

    if not user["is_active"]:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Your account has been deactivated by an administrator.",
                }
            ),
            403,
        )

    # Clear any previous session to avoid session fixation
    session.clear()
    session.permanent = True
    session["user_id"] = user["id"]
    session["email"] = user["email"]
    session["full_name"] = user["full_name"]
    session["role"] = user["role"]

    return (
        jsonify(
            {
                "success": True,
                "message": f"Signed in as {user['email']}.",
                "user": serialize_user_row(user),
                "redirect": "/index.html",
            }
        ),
        200,
    )


@app.route("/api/auth/admin-login", methods=["POST"])
def api_admin_login():
    """Authenticate strictly an administrator account (role='admin')."""
    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    password = data.get("password") or ""

    if not is_valid_email(email) or not password:
        return jsonify({"success": False, "error": "Please enter both admin email and password."}), 400

    try:
        with get_db_connection() as conn:
            user = conn.execute(
                """
                SELECT id, full_name, email, password_hash, role, is_active, created_at
                FROM users
                WHERE email = ?
                """,
                (email,),
            ).fetchone()
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"success": False, "error": "Invalid administrator email or password."}), 401

    if user["role"] != "admin":
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Access denied. This login is for administrators only.",
                }
            ),
            403,
        )

    if not user["is_active"]:
        return jsonify({"success": False, "error": "Administrator account is inactive."}), 403

    session.clear()
    session.permanent = True
    session["user_id"] = user["id"]
    session["email"] = user["email"]
    session["full_name"] = user["full_name"]
    session["role"] = user["role"]

    return (
        jsonify(
            {
                "success": True,
                "message": "Administrator login successful.",
                "user": serialize_user_row(user),
                "redirect": "/admin.html",
            }
        ),
        200,
    )


@app.route("/api/auth/logout", methods=["POST"])
def api_logout():
    """Clear the current Flask session."""
    session.clear()
    return jsonify({"success": True, "message": "Logged out successfully."}), 200


@app.route("/api/auth/me", methods=["GET"])
@login_required
def api_me():
    """Return safe profile details of the logged-in user."""
    user = get_current_user()
    return jsonify({"success": True, "user": serialize_user_row(user)}), 200


# ---------------------------------------------------------------------------
# 8. Admin Approved-Email Management APIs (Strictly Admin-Only)
# ---------------------------------------------------------------------------

def query_approved_summary(conn):
    """Fetch all approved emails joined with registration state and counts."""
    rows = conn.execute(
        """
        SELECT
            a.id,
            a.email,
            a.full_name,
            a.status,
            a.created_at,
            u.id AS user_id,
            u.role AS user_role,
            u.is_active AS user_is_active
        FROM approved_emails a
        LEFT JOIN users u ON u.email = a.email
        ORDER BY a.created_at DESC, a.id DESC
        """
    ).fetchall()

    items = [serialize_approved_row(row) for row in rows]
    total = len(items)
    active = sum(1 for item in items if item["status"] == "active")
    inactive = total - active
    registered = sum(1 for item in items if item["registered"])

    return {
        "users": items,
        "stats": {
            "total": total,
            "active": active,
            "inactive": inactive,
            "registered": registered,
        },
    }


@app.route("/api/admin/approved-emails", methods=["GET"])
@admin_required
def api_admin_list_approved():
    """List all approved emails and registration statistics (admin only)."""
    try:
        with get_db_connection() as conn:
            summary = query_approved_summary(conn)
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    return jsonify({"success": True, **summary}), 200


@app.route("/api/admin/approved-emails", methods=["POST"])
@admin_required
def api_admin_add_approved():
    """Approve a new email address for registration (admin only)."""
    admin_user = get_current_user()
    data = request.get_json(silent=True) or {}
    email = normalize_email(data.get("email"))
    full_name = (data.get("full_name") or "").strip()

    if not is_valid_email(email):
        return jsonify({"success": False, "error": "Please enter a valid email address."}), 400

    if not full_name:
        full_name = derive_name_from_email(email)

    try:
        with get_db_connection() as conn:
            existing = conn.execute(
                "SELECT id FROM approved_emails WHERE email = ?", (email,)
            ).fetchone()
            if existing:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "This email address is already in the approved list.",
                        }
                    ),
                    409,
                )

            cursor = conn.execute(
                """
                INSERT INTO approved_emails (email, full_name, status, added_by, created_at)
                VALUES (?, ?, 'active', ?, ?)
                """,
                (email, full_name, admin_user["id"], utc_now_iso()),
            )
            conn.commit()
            summary = query_approved_summary(conn)
            created_item = next(
                (item for item in summary["users"] if item["id"] == cursor.lastrowid),
                None,
            )
    except sqlite3.IntegrityError:
        return jsonify({"success": False, "error": "This email address is already approved."}), 409
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    return (
        jsonify(
            {
                "success": True,
                "message": f"Approved email '{email}' added.",
                "user": created_item,
                **summary,
            }
        ),
        201,
    )


@app.route("/api/admin/approved-emails/<int:entry_id>/toggle", methods=["PATCH"])
@admin_required
def api_admin_toggle_approved(entry_id):
    """
    Activate or deactivate an approved email address.
    Also synchronizes users.is_active for any matching non-admin account.
    """
    current_admin = get_current_user()
    try:
        with get_db_connection() as conn:
            row = conn.execute(
                "SELECT id, email, status FROM approved_emails WHERE id = ?",
                (entry_id,),
            ).fetchone()
            if not row:
                return jsonify({"success": False, "error": "Approved email entry not found."}), 404

            if row["email"] == current_admin["email"]:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "You cannot deactivate your own active administrator account.",
                        }
                    ),
                    400,
                )

            new_status = "inactive" if row["status"] == "active" else "active"
            new_active_flag = 1 if new_status == "active" else 0

            conn.execute(
                "UPDATE approved_emails SET status = ? WHERE id = ?",
                (new_status, entry_id),
            )
            # Sync registered normal user account status immediately
            conn.execute(
                "UPDATE users SET is_active = ? WHERE email = ? AND role != 'admin'",
                (new_active_flag, row["email"]),
            )
            conn.commit()
            summary = query_approved_summary(conn)
            updated_item = next(
                (item for item in summary["users"] if item["id"] == entry_id),
                None,
            )
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    return (
        jsonify(
            {
                "success": True,
                "message": f"'{row['email']}' is now {new_status}.",
                "user": updated_item,
                **summary,
            }
        ),
        200,
    )


@app.route("/api/admin/approved-emails/<int:entry_id>", methods=["DELETE"])
@admin_required
def api_admin_remove_approved(entry_id):
    """
    Remove an approved email from approved_emails and deactivate any matching
    non-admin user account so they immediately lose access.
    """
    current_admin = get_current_user()
    try:
        with get_db_connection() as conn:
            row = conn.execute(
                "SELECT id, email FROM approved_emails WHERE id = ?",
                (entry_id,),
            ).fetchone()
            if not row:
                return jsonify({"success": False, "error": "Approved email entry not found."}), 404

            if row["email"] == current_admin["email"]:
                return (
                    jsonify(
                        {
                            "success": False,
                            "error": "You cannot remove your own administrator email.",
                        }
                    ),
                    400,
                )

            conn.execute("DELETE FROM approved_emails WHERE id = ?", (entry_id,))
            conn.execute(
                "UPDATE users SET is_active = 0 WHERE email = ? AND role != 'admin'",
                (row["email"],),
            )
            conn.commit()
            summary = query_approved_summary(conn)
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    return (
        jsonify(
            {
                "success": True,
                "message": f"Removed '{row['email']}' from approved emails.",
                "removed_email": row["email"],
                **summary,
            }
        ),
        200,
    )


# ---------------------------------------------------------------------------
# 9. Preserved File-Management APIs (Now Protected by @login_required)
# ---------------------------------------------------------------------------

@app.route("/upload", methods=["POST"])
@login_required
def upload_files():
    """
    Accept single ('file') or multiple ('files') uploads via multipart/form-data.
    Validates file extension and 20 MB per-file size limit, saves physical files
    inside uploads/, and inserts metadata records into SQLite.
    """
    incoming_files = request.files.getlist("files")
    if not incoming_files:
        incoming_files = request.files.getlist("file")

    if not incoming_files:
        return (
            jsonify(
                {
                    "success": False,
                    "error": "No files found in request. Use form field 'file' or 'files'.",
                }
            ),
            400,
        )

    uploaded = []
    errors = []

    try:
        conn = get_db_connection()
    except sqlite3.Error as exc:
        return (
            jsonify({"success": False, "error": f"Database connection error: {exc}"}),
            500,
        )

    try:
        for file_obj in incoming_files:
            raw_name = (file_obj.filename or "").strip()
            if not raw_name:
                errors.append({"filename": "Unnamed file", "error": "Filename is empty."})
                continue

            display_name = clean_original_filename(raw_name)
            ext = get_file_extension(display_name)

            if not is_allowed_file(display_name):
                allowed_str = ", ".join(sorted(e.upper() for e in ALLOWED_EXTENSIONS))
                errors.append(
                    {
                        "filename": display_name,
                        "error": (
                            f"File type '.{ext or 'unknown'}' is not allowed. "
                            f"Allowed types: {allowed_str}."
                        ),
                    }
                )
                continue

            file_size = get_uploaded_file_size(file_obj)
            if file_size <= 0:
                errors.append(
                    {"filename": display_name, "error": "File is empty (0 bytes)."}
                )
                continue

            if file_size > MAX_FILE_SIZE_BYTES:
                max_mb = MAX_FILE_SIZE_BYTES // (1024 * 1024)
                errors.append(
                    {
                        "filename": display_name,
                        "error": f"File exceeds the maximum allowed size of {max_mb} MB per file.",
                    }
                )
                continue

            stored_name = build_safe_stored_filename(display_name)
            target_path = resolve_safe_upload_path(stored_name)
            if not target_path:
                errors.append(
                    {
                        "filename": display_name,
                        "error": "Generated filename was rejected for security reasons.",
                    }
                )
                continue

            try:
                file_obj.save(target_path)

                actual_size = os.path.getsize(target_path)
                if actual_size <= 0:
                    os.remove(target_path)
                    errors.append(
                        {"filename": display_name, "error": "File is empty (0 bytes)."}
                    )
                    continue

                if actual_size > MAX_FILE_SIZE_BYTES:
                    os.remove(target_path)
                    errors.append(
                        {
                            "filename": display_name,
                            "error": "File exceeds the 20 MB maximum size limit.",
                        }
                    )
                    continue

                upload_date = utc_now_iso()
                cursor = conn.execute(
                    """
                    INSERT INTO files (
                        original_filename,
                        stored_filename,
                        file_type,
                        file_size,
                        upload_date
                    )
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (display_name, stored_name, ext.upper(), actual_size, upload_date),
                )
                conn.commit()

                row = conn.execute(
                    """
                    SELECT id, original_filename, stored_filename, file_type, file_size, upload_date, is_shared
                    FROM files
                    WHERE id = ?
                    """,
                    (cursor.lastrowid,),
                ).fetchone()
                uploaded.append(serialize_file_row(row))

            except sqlite3.IntegrityError:
                conn.rollback()
                if os.path.exists(target_path):
                    os.remove(target_path)
                errors.append(
                    {
                        "filename": display_name,
                        "error": "A duplicate file record already exists in the database.",
                    }
                )
            except sqlite3.Error as exc:
                conn.rollback()
                if os.path.exists(target_path):
                    os.remove(target_path)
                errors.append(
                    {
                        "filename": display_name,
                        "error": f"Database error while saving metadata: {exc}",
                    }
                )
            except OSError as exc:
                conn.rollback()
                if os.path.exists(target_path):
                    os.remove(target_path)
                errors.append(
                    {
                        "filename": display_name,
                        "error": f"Failed to save file on server: {exc}",
                    }
                )
    finally:
        conn.close()

    if not uploaded:
        return (
            jsonify(
                {
                    "success": False,
                    "error": errors[0]["error"] if errors else "Upload failed.",
                    "uploaded": [],
                    "errors": errors,
                }
            ),
            400,
        )

    status_code = 207 if errors else 201
    return (
        jsonify(
            {
                "success": True,
                "message": f"Uploaded {len(uploaded)} file(s) successfully.",
                "uploaded": uploaded,
                "errors": errors,
            }
        ),
        status_code,
    )


@app.route("/files", methods=["GET"])
@login_required
def list_files():
    """Retrieve uploaded file metadata from SQLite (newest first)."""
    try:
        with get_db_connection() as conn:
            rows = conn.execute(
                """
                SELECT id, original_filename, stored_filename, file_type, file_size, upload_date, is_shared
                FROM files
                ORDER BY upload_date DESC, id DESC
                """
            ).fetchall()
    except sqlite3.Error as exc:
        return (
            jsonify({"success": False, "error": f"Database error: {exc}"}),
            500,
        )

    files = [serialize_file_row(row) for row in rows]
    return jsonify({"success": True, "count": len(files), "files": files}), 200


@app.route("/storage", methods=["GET"])
@login_required
def storage_stats():
    """Return real storage statistics calculated from SQLite."""
    image_exts = {"jpg", "jpeg", "png"}
    doc_exts = {"pdf", "docx", "txt"}
    archive_exts = {"zip"}
    cutoff = datetime.now(timezone.utc) - timedelta(days=7)

    try:
        with get_db_connection() as conn:
            rows = conn.execute(
                "SELECT file_type, file_size, upload_date, is_shared FROM files"
            ).fetchall()
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    used_bytes = 0
    shared_count = 0
    recent_count = 0
    categories = {
        "documents": {"count": 0, "bytes": 0},
        "images": {"count": 0, "bytes": 0},
        "archives": {"count": 0, "bytes": 0},
    }

    for row in rows:
        size = int(row["file_size"] or 0)
        ext = (row["file_type"] or "").lower()
        used_bytes += size
        if row["is_shared"]:
            shared_count += 1
        try:
            dt = datetime.fromisoformat(row["upload_date"].replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            if dt >= cutoff:
                recent_count += 1
        except (ValueError, AttributeError):
            pass

        if ext in doc_exts:
            categories["documents"]["count"] += 1
            categories["documents"]["bytes"] += size
        elif ext in image_exts:
            categories["images"]["count"] += 1
            categories["images"]["bytes"] += size
        elif ext in archive_exts:
            categories["archives"]["count"] += 1
            categories["archives"]["bytes"] += size

    available_bytes = max(0, STORAGE_QUOTA_BYTES - used_bytes)
    used_percent = round((used_bytes / STORAGE_QUOTA_BYTES) * 100, 2) if STORAGE_QUOTA_BYTES else 0

    return (
        jsonify(
            {
                "success": True,
                "total_files": len(rows),
                "used_bytes": used_bytes,
                "available_bytes": available_bytes,
                "quota_bytes": STORAGE_QUOTA_BYTES,
                "used_percent": min(100.0, used_percent),
                "shared_count": shared_count,
                "recent_count": recent_count,
                "categories": categories,
            }
        ),
        200,
    )


@app.route("/download/<filename>", methods=["GET"])
@login_required
def download_file(filename):
    """
    Look up the requested stored filename in SQLite and serve the physical file
    from uploads/ as a downloadable attachment using its original filename.
    """
    safe_path = resolve_safe_upload_path(filename)
    if not safe_path:
        return jsonify({"success": False, "error": "Invalid filename."}), 400

    try:
        with get_db_connection() as conn:
            row = conn.execute(
                """
                SELECT id, original_filename, stored_filename
                FROM files
                WHERE stored_filename = ?
                """,
                (filename,),
            ).fetchone()
    except sqlite3.Error as exc:
        return (
            jsonify({"success": False, "error": f"Database error: {exc}"}),
            500,
        )

    if not row:
        return jsonify({"success": False, "error": "File not found."}), 404

    verified_path = resolve_safe_upload_path(row["stored_filename"])
    if not verified_path or not os.path.isfile(verified_path):
        return (
            jsonify(
                {
                    "success": False,
                    "error": "Database record found, but physical file is missing from storage.",
                }
            ),
            404,
        )

    response = send_file(
        verified_path,
        as_attachment=True,
        download_name=row["original_filename"],
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.route("/preview/<filename>", methods=["GET"])
@login_required
def preview_file(filename):
    """
    Safely serve images, PDFs, or plain text files inline for browser preview.
    Executable or unsupported formats are never served inline.
    """
    safe_path = resolve_safe_upload_path(filename)
    if not safe_path:
        return jsonify({"success": False, "error": "Invalid filename."}), 400

    try:
        with get_db_connection() as conn:
            row = conn.execute(
                """
                SELECT id, original_filename, stored_filename, file_type
                FROM files
                WHERE stored_filename = ?
                """,
                (filename,),
            ).fetchone()
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    if not row:
        return jsonify({"success": False, "error": "File not found."}), 404

    ext = (row["file_type"] or "").lower()
    if ext not in PREVIEWABLE_EXTENSIONS:
        return jsonify({"success": False, "error": "Preview is not supported for this file type."}), 415

    verified_path = resolve_safe_upload_path(row["stored_filename"])
    if not verified_path or not os.path.isfile(verified_path):
        return jsonify({"success": False, "error": "File not found on disk."}), 404

    response = send_file(
        verified_path,
        mimetype=PREVIEW_MIME_TYPES[ext],
        as_attachment=False,
        download_name=row["original_filename"],
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Disposition"] = "inline"
    return response


@app.route("/share/<filename>", methods=["POST"])
@login_required
def toggle_share_file(filename):
    """Toggle or set a file's is_shared flag in SQLite."""
    safe_path = resolve_safe_upload_path(filename)
    if not safe_path:
        return jsonify({"success": False, "error": "Invalid filename."}), 400

    body = request.get_json(silent=True) or {}
    explicit_state = body.get("is_shared")

    try:
        with get_db_connection() as conn:
            row = conn.execute(
                """
                SELECT id, original_filename, stored_filename, file_type, file_size, upload_date, is_shared
                FROM files
                WHERE stored_filename = ?
                """,
                (filename,),
            ).fetchone()
            if not row:
                return jsonify({"success": False, "error": "File not found."}), 404

            if isinstance(explicit_state, bool):
                new_flag = 1 if explicit_state else 0
            else:
                new_flag = 0 if row["is_shared"] else 1

            conn.execute(
                "UPDATE files SET is_shared = ? WHERE id = ?",
                (new_flag, row["id"]),
            )
            conn.commit()
            updated = conn.execute(
                """
                SELECT id, original_filename, stored_filename, file_type, file_size, upload_date, is_shared
                FROM files
                WHERE id = ?
                """,
                (row["id"],),
            ).fetchone()
    except sqlite3.Error as exc:
        return jsonify({"success": False, "error": f"Database error: {exc}"}), 500

    return (
        jsonify(
            {
                "success": True,
                "message": (
                    f"'{updated['original_filename']}' added to Shared Files."
                    if new_flag
                    else f"'{updated['original_filename']}' removed from Shared Files."
                ),
                "file": serialize_file_row(updated),
            }
        ),
        200,
    )


@app.route("/delete/<filename>", methods=["DELETE"])
@login_required
def delete_file(filename):
    """Delete both the physical file from uploads/ and its matching SQLite record."""
    safe_path = resolve_safe_upload_path(filename)
    if not safe_path:
        return jsonify({"success": False, "error": "Invalid filename."}), 400

    try:
        with get_db_connection() as conn:
            row = conn.execute(
                """
                SELECT id, original_filename, stored_filename
                FROM files
                WHERE stored_filename = ?
                """,
                (filename,),
            ).fetchone()

            if not row:
                return jsonify({"success": False, "error": "File not found."}), 404

            verified_path = resolve_safe_upload_path(row["stored_filename"])
            if verified_path and os.path.exists(verified_path):
                os.remove(verified_path)

            conn.execute("DELETE FROM files WHERE id = ?", (row["id"],))
            conn.commit()
    except OSError as exc:
        return (
            jsonify({"success": False, "error": f"Unable to delete file from disk: {exc}"}),
            500,
        )
    except sqlite3.Error as exc:
        return (
            jsonify({"success": False, "error": f"Database error while deleting record: {exc}"}),
            500,
        )

    return (
        jsonify(
            {
                "success": True,
                "message": f"File '{row['original_filename']}' deleted successfully.",
                "deleted": row["stored_filename"],
                "original_filename": row["original_filename"],
            }
        ),
        200,
    )


# ---------------------------------------------------------------------------
# 10. Run Flask Development Server
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    init_db()
    local_ip = get_local_ip()
    print("=" * 60)
    print("  CloudVault Backend (Phase 4 - Flask + SQLite + Auth)")
    print("  Local URL  : http://127.0.0.1:5000")
    print(f"  Network URL: http://{local_ip}:5000")
    print(f"  Database   : {DATABASE_PATH}")
    if not admin_account_exists():
        print("  Setup      : No admin account found yet!")
        print("               Run: flask --app app create-admin")
    print("  Press CTRL+C to stop the server.")
    print("=" * 60)
    app.run(host="0.0.0.0", port=5000, debug=os.environ.get("FLASK_DEBUG", "0") == "1")
