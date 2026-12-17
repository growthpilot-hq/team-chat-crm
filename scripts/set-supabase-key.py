#!/usr/bin/env python3
"""Save the Supabase secret key into .env.local without showing it.

Copy the key in the Supabase dashboard, then run: python3 scripts/set-supabase-key.py
The key is read from the clipboard, which is emptied once it is saved.
"""
import base64
import json
import pathlib
import re
import subprocess
import sys
import urllib.error
import urllib.request

ENV = pathlib.Path(__file__).resolve().parent.parent / ".env.local"
NAME = "SUPABASE_SERVICE_ROLE_KEY"


def problem(key: str) -> str:
    """Say why the copied text cannot be the secret key, without echoing it."""
    if not key:
        return "Nothing is copied."
    if key.startswith("sb_publishable_"):
        return "You copied the publishable key. Copy the one under Secret keys."
    if not key.isascii() or "*" in key:
        return "You copied the hidden version with dots. Use the copy icon next to the key."
    if not re.fullmatch(r"[A-Za-z0-9._-]{20,}", key):
        return f"What is copied ({len(key)} characters) is not a key."
    # Anything else may be a password or another service's key: never send it.
    if not key.startswith(("sb_secret_", "eyJ")):
        return f"What is copied ({len(key)} characters) is not the secret key; it does not start with sb_secret_."
    return ""


def kind(key: str) -> str:
    """Describe a refused key. Only its type and length, never its contents."""
    if key.startswith("sb_secret_"):
        return f"a secret key ({len(key)} characters), but not one this database knows, perhaps from another project"
    if key.startswith("eyJ"):
        try:
            body = key.split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
            return f"an old-style '{claims.get('role')}' key for project {claims.get('ref')}"
        except (IndexError, ValueError):
            return "a damaged old-style key"
    return "something that is not a key"


def main() -> None:
    text = ENV.read_text()
    url = re.search(r"^NEXT_PUBLIC_SUPABASE_URL=(\S+)", text, re.M).group(1)
    if not url.endswith(".supabase.co"):
        sys.exit("The app is not pointed at a Supabase project. Nothing changed.")
    key = subprocess.run(["pbpaste"], capture_output=True, text=True, check=True).stdout.strip()
    if reason := problem(key):
        sys.exit(f"{reason} Nothing changed.")

    # Only a secret key may list users, so this rejects a wrong key or project.
    request = urllib.request.Request(
        f"{url}/auth/v1/admin/users?per_page=1",
        headers={"apikey": key, "Authorization": f"Bearer {key}", "User-Agent": "team-chat-setup"},
    )
    try:
        urllib.request.urlopen(request, timeout=20).close()
    except urllib.error.HTTPError as error:
        sys.exit(f"Refused ({error.code}). You copied {kind(key)}. Nothing changed.")
    except urllib.error.URLError as error:
        sys.exit(f"Could not reach the database ({error.reason}). Nothing changed.")

    line = f"{NAME}={key}"
    text, found = re.subn(rf"^{NAME}=.*$", lambda _: line, text, flags=re.M)
    ENV.write_text(text if found else f"{text.rstrip()}\n{line}\n")
    subprocess.run(["pbcopy"], input="", text=True, check=True)
    print("Saved. The database accepted the key, and the clipboard was emptied.")


if __name__ == "__main__":
    main()
