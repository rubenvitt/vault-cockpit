#!/usr/bin/env python3
# vendored from vault-skills@1d4af6d (feat/vcp-156-tolerates) – nach Merge neu kopieren
"""Mycel-Werkzeug: Lebenszyklus, Suche, Graph und Hygiene für das LLM-Wiki eines Vaults.

Umsetzung der Muster aus „LLM Wiki v2" (rohitg00) auf Karpathys LLM-Wiki:
Vergessen (Retention-Kurve), berechnete Confidence, Supersession, Konsolidierung,
typisierte Beziehungen, Hybrid-Suche, Datenschutz-Scan, Audit-Trail und Hooks.

Nur Standardbibliothek. Zustand liegt vault-lokal in `wiki/.mycel/`:
  access.jsonl  Lesezugriffe (vom Hook geschrieben)
  audit.jsonl   jede Frontmatter-Änderung dieses Werkzeugs mit Vorher-Wert (revert-fähig)
  config.json   optionale Überschreibungen (siehe DEFAULT_CONFIG)
  state.json    interner Zustand (z. B. letzter Auto-Fade)

Aufruf: mycel.py <befehl> [VAULT] …   (VAULT = Vault-Wurzel, Default: aktuelles Verzeichnis)
"""
import argparse
import datetime as dt
import glob
import json
import math
import os
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import uuid
from collections import Counter, defaultdict

WIKI_TYPES = ("sources", "entities", "concepts", "synthesis", "questions", "procedures")
SPECIAL_PAGES = {"index", "log", "schema"}
REQUIRED_KEYS = ("type", "title", "summary", "created", "updated", "tags", "status", "confidence")
STATUS_DEPRIORITIZED = {"faded": 0.5, "stale": 0.6}
STATUS_EXCLUDED = {"archived"}
FADEABLE = {"active": "active", "open": "open"}  # Status, die verblassen dürfen
RELATION_TYPES = {
    "uses", "depends-on", "part-of", "instance-of", "extends", "supports", "contradicts",
    "caused", "fixed", "supersedes", "authored-by", "owned-by", "alternative-to", "related-to",
    "refines", "refined-by", "tolerates",
}
COCKPIT_CONFIG = os.path.expanduser("~/.config/mycel/cockpit.json")
CONFIDENCE_BASE = {"high": 0.9, "medium": 0.7, "low": 0.45, "speculative": 0.25}

DEFAULT_CONFIG = {
    # Stabilität in Tagen je Verfallsklasse (Ebbinghaus: R = exp(-t/S))
    "decay_days": {"fast": 60, "medium": 180, "slow": 540},
    # Default-Verfallsklasse je Seitentyp; `decay:` im Frontmatter überschreibt
    "decay_by_type": {
        "source": "medium", "entity": "medium", "concept": "slow", "synthesis": "slow",
        "question": "fast", "procedure": "slow",
    },
    "fade_threshold": 0.2,      # Retention darunter → Kandidat für status: faded
    "revive_threshold": 0.6,    # verblasste Seite mit Retention darüber → wieder active
    "auto_fade": True,          # SessionStart-Hook wendet Fade/Revive einmal täglich an
    "draft_decision_days": 30,  # Entwurf (status: draft) strikt älter als so viele Tage → Entscheidungsbedarf
    "lint_reminder_days": 30,   # SessionStart erinnert, wenn der letzte Lint älter ist
}

SECRET_PATTERNS = [
    ("private-key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY")),
    ("aws-access-key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("github-token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b")),
    ("anthropic-key", re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}")),
    ("openai-key", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9]{32,}")),
    ("slack-token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("jwt", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")),
    ("iban", re.compile(r"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b")),
    ("credential-assignment", re.compile(
        r"(?i)\b(?:passwor[dt]|passwd|pwd|api[_-]?key|secret|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*[\"']?"
        r"(?=[^\s\"']*[0-9])(?=[^\s\"']*[A-Za-z])[^\s\"'<>{}]{8,}")),
]

LINK_RE = re.compile(r"!?\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]")
RELATION_RE = re.compile(r"^\s*([a-z][a-z-]*)\s+\[\[([^\]|#\n]+)")
KEY_RE = re.compile(r"^([A-Za-z_][\w-]*):(?:\s+(.*))?$")
TODAY = dt.date.today()


def read(path, errors="strict"):
    with open(path, encoding="utf-8", errors=errors) as f:
        return f.read()


# ---------------------------------------------------------------- Frontmatter

def split_frontmatter(text):
    """(frontmatter_zeilen, body) — tolerant, ohne YAML-Bibliothek."""
    if not text.startswith("---"):
        return None, text
    lines = text.split("\n")
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            return lines[1:i], "\n".join(lines[i + 1:])
    return None, text


def _unquote(v):
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
        return v[1:-1].replace("''", "'") if v[0] == "'" else v[1:-1]
    return v


def parse_frontmatter(fm_lines):
    """Gibt (dict, doppelte_keys) zurück. Listen: inline [a, b] und Blocklisten."""
    data, dupes, current = {}, [], None
    for line in fm_lines or []:
        m = KEY_RE.match(line)
        if m and not line.startswith((" ", "\t")):
            key, val = m.group(1), (m.group(2) or "").strip()
            if key in data:
                dupes.append(key)
            if val == "":
                data[key], current = [], key
            elif val.startswith("[") and val.endswith("]"):
                inner = val[1:-1].strip()
                data[key] = [_unquote(x) for x in inner.split(",")] if inner else []
                current = None
            else:
                data[key], current = _unquote(val), None
        elif current and re.match(r"^\s*-\s+", line):
            data[current].append(_unquote(re.sub(r"^\s*-\s+", "", line)))
        elif current and line.strip() and not line.startswith((" ", "\t", "-")):
            current = None
    return data, dupes


def _render(key, value):
    def q(s):
        s = str(s)
        return "'" + s.replace("'", "''") + "'"
    if isinstance(value, list):
        return [f"{key}:"] + [f"  - {q(v)}" for v in value]
    return [f"{key}: {q(value)}"]


def set_frontmatter(path, updates):
    """Setzt/entfernt Top-Level-Keys (None = entfernen), ohne übrige Zeilen umzuformatieren.
    Gibt {key: vorher} zurück."""
    text = read(path)
    fm, body = split_frontmatter(text)
    if fm is None:
        fm, body = [], text
    before_data, _ = parse_frontmatter(fm)
    before = {k: before_data.get(k) for k in updates}
    out, skip = [], False
    handled = set()
    for line in fm:
        m = KEY_RE.match(line)
        if m and not line.startswith((" ", "\t")):
            key = m.group(1)
            skip = False
            if key in updates:
                skip = True
                if key not in handled and updates[key] is not None:
                    out.extend(_render(key, updates[key]))
                handled.add(key)
                continue
        elif skip and (line.startswith((" ", "\t")) or re.match(r"^-\s+", line)):
            continue
        else:
            skip = False
        out.append(line)
    for key, val in updates.items():
        if key not in handled and val is not None:
            out.extend(_render(key, val))
    with open(path, "w", encoding="utf-8") as f:
        f.write("---\n" + "\n".join(out) + "\n---\n" + body)
    return before


# ---------------------------------------------------------------- Vault-Modell

def parse_date(v):
    if not v or not isinstance(v, str):
        return None
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", v.strip())
    if not m:
        return None
    try:
        return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def strip_code(text):
    text = re.sub(r"```.*?```", "", text, flags=re.S)
    return re.sub(r"`[^`\n]*`", "", text)


def link_targets(text):
    # `[[ziel\|alias]]` in Tabellen: der Backslash maskiert nur die Pipe
    return [os.path.basename(t.strip().rstrip("\\")).removesuffix(".md").lower() for t in LINK_RE.findall(strip_code(text))]


def load_config(vault):
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    p = os.path.join(vault, "wiki", ".mycel", "config.json")
    if os.path.exists(p):
        try:
            user = json.loads(read(p))
            for k, v in user.items():
                if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                    cfg[k].update(v)
                else:
                    cfg[k] = v
        except (OSError, json.JSONDecodeError):
            pass
    return cfg


def state_dir(vault):
    d = os.path.join(vault, "wiki", ".mycel")
    os.makedirs(d, exist_ok=True)
    return d


class Page:
    def __init__(self, vault, path):
        self.path = path
        self.rel = os.path.relpath(path, vault)
        self.slug = os.path.basename(path).removesuffix(".md")
        self.folder = self.rel.split(os.sep)[1] if self.rel.count(os.sep) >= 2 else ""
        text = read(path, "ignore")
        fm_lines, self.body = split_frontmatter(text)
        self.has_frontmatter = fm_lines is not None
        self.fm, self.dupe_keys = parse_frontmatter(fm_lines)
        self.fm_text = "\n".join(fm_lines or [])
        self.links = set(link_targets(self.body)) | set(link_targets(self.fm_text))
        self.relations = []
        rel = self.fm.get("relations")
        for item in rel if isinstance(rel, list) else []:
            m = RELATION_RE.match(item)
            if m:
                self.relations.append((m.group(1), os.path.basename(m.group(2).strip()).removesuffix(".md").lower()))
            else:
                self.relations.append(("?", item))
        for key in ("supersedes",):
            vals = self.fm.get(key)
            for v in (vals if isinstance(vals, list) else [vals] if vals else []):
                for t in link_targets(str(v)) or [str(v).lower()]:
                    self.relations.append(("supersedes", t))

    # Felder
    def get(self, key, default=None):
        v = self.fm.get(key)
        return default if v in (None, "", []) else v

    @property
    def type(self):
        return self.get("type", {"sources": "source", "entities": "entity", "concepts": "concept",
                                 "synthesis": "synthesis", "questions": "question",
                                 "procedures": "procedure"}.get(self.folder, "unknown"))

    @property
    def status(self):
        return str(self.get("status", "active")).lower()

    @property
    def superseded_by(self):
        v = self.get("superseded_by")
        if not v:
            return None
        t = link_targets(str(v))
        return t[0] if t else str(v).lower()

    def sources(self):
        v = self.get("sources", [])
        return v if isinstance(v, list) else [v]

    def words(self):
        return len(re.findall(r"\w+", self.body))


class Vault:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self.cfg = load_config(self.root)
        self.pages = {}
        for folder in WIKI_TYPES:
            for p in glob.glob(os.path.join(self.root, "wiki", folder, "**", "*.md"), recursive=True):
                pg = Page(self.root, p)
                self.pages.setdefault(pg.slug.lower(), pg)
        self._all_names = None
        self._access = None
        self._inbound = None

    # Namensauflösung über den ganzen Vault, damit Links auf Nicht-Wiki-Notizen nicht als kaputt gelten
    def all_names(self):
        if self._all_names is None:
            names = set()
            skip = {".obsidian", ".trash", ".smart-env", ".git", "node_modules", ".mycel"}
            for dirpath, dirnames, filenames in os.walk(self.root):
                dirnames[:] = [d for d in dirnames if d not in skip]
                for fn in filenames:
                    names.add(fn.lower())
                    if fn.lower().endswith(".md"):
                        names.add(fn[:-3].lower())
            self._all_names = names
        return self._all_names

    def inbound(self):
        if self._inbound is None:
            inbound = defaultdict(set)
            for slug, pg in self.pages.items():
                for t in pg.links:
                    if t != slug:
                        inbound[t].add(slug)
            self._inbound = inbound
        return self._inbound

    def access(self):
        """slug → (letzter Zugriff, Anzahl Zugriffstage)"""
        if self._access is None:
            days = defaultdict(set)
            p = os.path.join(self.root, "wiki", ".mycel", "access.jsonl")
            if os.path.exists(p):
                for line in read(p, "ignore").splitlines():
                    try:
                        e = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    d = parse_date(e.get("ts", ""))
                    slug = os.path.basename(e.get("page", "")).removesuffix(".md").lower()
                    if d and slug:
                        days[slug].add(d)
            self._access = {s: (max(ds), len(ds)) for s, ds in days.items()}
        return self._access

    # ------------------------------------------------------------ Lebenszyklus
    def lifecycle(self, pg):
        cfg = self.cfg
        decay = str(pg.get("decay", cfg["decay_by_type"].get(pg.type, "medium"))).lower()
        anchor = parse_date(pg.get("confirmed")) or parse_date(pg.get("updated")) or parse_date(pg.get("created"))
        last_access, access_days = self.access().get(pg.slug.lower(), (None, 0))
        if last_access and (anchor is None or last_access > anchor):
            anchor = last_access
        n_sources = len(pg.sources())
        n_inbound = len(self.inbound().get(pg.slug.lower(), ()))
        reinforcement = n_sources + access_days + n_inbound / 2
        if decay == "none":
            retention = 1.0
        else:
            stability = cfg["decay_days"].get(decay, cfg["decay_days"]["medium"]) * (1 + 0.5 * math.log1p(reinforcement))
            age = (TODAY - anchor).days if anchor else stability
            retention = math.exp(-max(age, 0) / stability)
        base = CONFIDENCE_BASE.get(str(pg.get("confidence", "")).lower(), 0.6)
        score = min(1.0, base + min(0.1, 0.03 * max(n_sources - 1, 0))) * (0.6 + 0.4 * retention)
        if pg.superseded_by:
            score *= 0.5
        if any(r == "contradicts" for r, _ in pg.relations) or has_unresolved_conflict(pg.body):
            score -= 0.1
        return {
            "slug": pg.slug, "path": pg.rel, "type": pg.type, "status": pg.status, "decay": decay,
            "anchor": anchor.isoformat() if anchor else None,
            "last_access": last_access.isoformat() if last_access else None,
            "access_days": access_days, "sources": n_sources, "inbound": n_inbound,
            "retention": round(retention, 3), "confidence_score": round(max(0.0, score), 3),
            "confidence": pg.get("confidence"), "superseded_by": pg.superseded_by,
        }

    def quality(self, pg):
        s = 0.0
        summary = str(pg.get("summary", ""))
        s += 0.15 if 0 < len(summary) <= 80 else 0.05 if summary else 0
        s += 0.2 if pg.sources() or pg.type == "source" else 0
        outgoing = {t for t in pg.links if t in self.pages and t != pg.slug.lower()}
        s += 0.2 if len(outgoing) >= 2 else 0.1 if outgoing else 0
        s += 0.15 if self.inbound().get(pg.slug.lower()) else 0
        w = pg.words()
        s += 0.15 if w >= 80 else 0.07 if w >= 30 else 0
        s += 0.05 if pg.get("tags") else 0
        s += 0.1 if "[TODO" not in pg.body else 0
        return round(s, 2)


# ---------------------------------------------------------------- Audit

def audit_write(vault, op, changes, note=""):
    op_id = dt.datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
    with open(os.path.join(state_dir(vault), "audit.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps({"id": op_id, "ts": dt.datetime.now().isoformat(timespec="seconds"),
                            "op": op, "note": note, "changes": changes}, ensure_ascii=False) + "\n")
    return op_id


def apply_changes(vault, op, plan, note=""):
    """plan: {rel_pfad: {key: neuer_wert|None}} → schreibt, protokolliert, gibt op_id zurück."""
    changes = []
    for rel, updates in plan.items():
        updates = dict(updates)
        path = os.path.join(vault, rel)
        if "__body__" in updates:  # Pseudo-Key: ganzer Body (Frontmatter bleibt unberührt)
            new_body = updates.pop("__body__")
            text = read(path)
            old_body = split_frontmatter(text)[1]
            with open(path, "w", encoding="utf-8") as f:
                f.write(text[:len(text) - len(old_body)] + new_body)
            changes.append({"file": rel, "key": "__body__", "before": old_body, "after": new_body})
        before = set_frontmatter(path, updates) if updates else {}
        for k, v in updates.items():
            changes.append({"file": rel, "key": k, "before": before.get(k), "after": v})
    return audit_write(vault, op, changes, note) if changes else None


# ---------------------------------------------------------------- Suche

def fold(s):
    return s.lower().translate(str.maketrans({"ä": "a", "ö": "o", "ü": "u", "ß": "ss"}))


STOP = set("der die das und oder ein eine einer eines den dem des ist sind im in zu zum zur mit von für auf als an bei aus wie was wer the a an of and or to in for on is are with by".split())


def tokens(text):
    out = []
    for t in re.findall(r"\w+", fold(text)):
        if len(t) < 2 or t in STOP or t.isdigit():
            continue
        for suf in ("ungen", "ung", "en", "er", "es", "e", "s", "n"):
            if len(t) > 5 and t.endswith(suf):
                t = t[: -len(suf)]
                break
        out.append(t)
    return out


def bm25(v, query, k1=1.4, b=0.75):
    q = set(tokens(query))
    if not q:
        return []
    docs = {}
    for slug, pg in v.pages.items():
        tags = pg.get("tags", [])
        tags = " ".join(tags) if isinstance(tags, list) else str(tags)
        weighted = (" ".join([str(pg.get("title", pg.slug))] * 3) + " " + " ".join([str(pg.get("summary", ""))] * 2)
                    + " " + " ".join([tags] * 2) + " " + pg.slug.replace("-", " ") * 2 + " " + pg.body)
        docs[slug] = Counter(tokens(weighted))
    n = len(docs)
    avg = sum(sum(c.values()) for c in docs.values()) / max(n, 1)
    df = Counter(t for c in docs.values() for t in q if t in c)
    scores = {}
    for slug, c in docs.items():
        dl = sum(c.values())
        s = 0.0
        for t in q:
            if t in c:
                idf = math.log(1 + (n - df[t] + 0.5) / (df[t] + 0.5))
                s += idf * c[t] * (k1 + 1) / (c[t] + k1 * (1 - b + b * dl / avg))
        if s > 0:
            scores[slug] = s
    return sorted(scores, key=scores.get, reverse=True)


def graph_edges(v):
    edges = defaultdict(list)  # slug → [(nachbar, gewicht, typ)]
    for slug, pg in v.pages.items():
        typed = {t for _, t in pg.relations}
        for rtype, t in pg.relations:
            if t in v.pages:
                edges[slug].append((t, 1.0, rtype))
                edges[t].append((slug, 1.0, "~" + rtype))
        for t in pg.links:
            if t in v.pages and t != slug and t not in typed:
                edges[slug].append((t, 0.5, "links"))
                edges[t].append((slug, 0.5, "~links"))
    return edges


def graph_stream(v, seeds, depth=2):
    edges = graph_edges(v)
    score = defaultdict(float)
    for rank, seed in enumerate(seeds, 1):
        frontier, seen = [(seed, 1.0)], {seed}
        for d in range(1, depth + 1):
            nxt = []
            for node, w in frontier:
                for nb, ew, _ in edges.get(node, ()):
                    if nb in seen:
                        continue
                    seen.add(nb)
                    val = w * ew / d
                    score[nb] += val / rank
                    nxt.append((nb, val))
            frontier = nxt
    return sorted(score, key=score.get, reverse=True)


def vector_stream(v, query):
    """Semantische Treffer aus dem Embedding-Index des Vault Cockpits (bge-m3, ganzer Vault).
    Zugang steht in COCKPIT_CONFIG als {"url": …, "token": …}; den Token erzeugt das Cockpit
    unter Einstellungen → API-Tokens. Die Datei liegt bewusst außerhalb des Vaults.
    Ohne Konfiguration oder bei Fehlern leer: Die Suche läuft dann mit BM25 + Graph weiter."""
    try:
        cfg = json.loads(read(COCKPIT_CONFIG))
        base, token = str(cfg.get("url") or "").rstrip("/"), str(cfg.get("token") or "")
    except (OSError, ValueError, AttributeError):
        return []
    if not base or not token:
        return []
    url = base + "/api/search?" + urllib.parse.urlencode(
        {"q": query, "mode": "semantic", "folder": "wiki", "limit": 50})
    # Der Proxy vor dem Cockpit sperrt den Standard-User-Agent „Python-urllib“ (403)
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/json",
                                               "User-Agent": "mycel"})
    try:
        with urllib.request.urlopen(req, timeout=3) as r:
            data = json.load(r)
        hits = [h["path"] for h in data["results"]]
    except (OSError, ValueError, KeyError, TypeError) as e:
        print(f"mycel: Cockpit-Vektoren nicht verfügbar ({e}), Suche ohne Vektor-Stream", file=sys.stderr)
        return []
    # Cockpit liefert NFC-Pfade mit „/“, macOS legt Dateinamen als NFD ab
    by_path = {unicodedata.normalize("NFC", pg.rel.replace(os.sep, "/")): slug for slug, pg in v.pages.items()}
    ranked = [by_path.get(unicodedata.normalize("NFC", p)) for p in hits]
    return [s for s in dict.fromkeys(ranked) if s]


def hybrid_search(v, query, limit=10, include_faded=True):
    kw = bm25(v, query)
    seeds = kw[:5]
    streams = {"bm25": kw[:50], "graph": graph_stream(v, seeds)[:50], "vektor": vector_stream(v, query)}
    fused = defaultdict(float)
    hits = defaultdict(list)
    for name, ranking in streams.items():
        for rank, slug in enumerate(ranking, 1):
            fused[slug] += 1 / (60 + rank)
            hits[slug].append(name)
    results = []
    for slug, s in fused.items():
        pg = v.pages[slug]
        if pg.status in STATUS_EXCLUDED:
            continue
        lc = v.lifecycle(pg)
        factor = STATUS_DEPRIORITIZED.get(pg.status, 1.0)
        if lc["superseded_by"]:
            factor = min(factor, 0.4)
        if not include_faded and pg.status == "faded":
            continue
        results.append({**lc, "score": round(s * factor * (0.8 + 0.2 * lc["retention"]) * 1000, 2),
                        "streams": hits[slug], "title": pg.get("title", slug),
                        "summary": pg.get("summary", "")})
    results.sort(key=lambda r: r["score"], reverse=True)
    return results[:limit]


# ---------------------------------------------------------------- Datenschutz

def scan_text(text):
    found = []
    for lineno, line in enumerate(text.split("\n"), 1):
        for name, rx in SECRET_PATTERNS:
            m = rx.search(line)
            if not m:
                continue
            if name == "iban" and not iban_valid(m.group(0)):
                continue
            s = m.group(0)
            found.append({"line": lineno, "kind": name, "match": s[:6] + "…" if len(s) > 8 else "…"})
    return found


def iban_valid(s):
    s = s.replace(" ", "")
    if not 15 <= len(s) <= 34:
        return False
    num = "".join(str(int(c, 36)) for c in s[4:] + s[:4])
    return int(num) % 97 == 1


# ---------------------------------------------------------------- Lint

def last_op_date(vault, op):
    p = os.path.join(vault, "wiki", "log.md")
    if not os.path.exists(p):
        return None
    dates = [parse_date(m) for m in re.findall(rf"^## \[(\d{{4}}-\d{{2}}-\d{{2}})\] {op}\b", read(p), re.M)]
    dates = [d for d in dates if d]
    return max(dates) if dates else None


def partner_wiki_names(vault):
    """Slugs im Wiki des Partner-Vaults (Vault-Parameter `bruecke_partner`, Fallback `traum_partner`, der CLAUDE.md).
    Links dorthin stammen aus dem Vault-Split und gelten nicht als kaputt."""
    try:
        claude_md = read(os.path.join(vault, "CLAUDE.md"))
    except OSError:
        return set()
    m = None
    for key in ("bruecke_partner", "traum_partner"):  # neuer Name gewinnt, alter bleibt Fallback
        m = re.search(rf"\|\s*`{key}`\s*\|\s*`?([^`|\s]+)`?\s*\|", claude_md)
        if m:
            break
    if not m:
        return set()
    partner = os.path.expanduser(m.group(1))
    return {os.path.basename(p)[:-3].lower() for p in glob.glob(os.path.join(partner, "wiki", "**", "*.md"), recursive=True)}


def lint(v):
    f = defaultdict(list)
    names = v.all_names()
    partner = partner_wiki_names(v.root)
    partner_links = Counter()
    inbound = v.inbound()
    broken_targets = Counter()
    for slug, pg in v.pages.items():
        if not pg.has_frontmatter:
            f["meta"].append({"page": pg.rel, "problem": "kein Frontmatter"})
        else:
            missing = [k for k in REQUIRED_KEYS if pg.get(k) is None]
            if missing:
                f["meta"].append({"page": pg.rel, "problem": "fehlt: " + ", ".join(missing)})
            if len(str(pg.get("summary", ""))) > 80:
                f["meta"].append({"page": pg.rel, "problem": "summary > 80 Zeichen"})
            if pg.dupe_keys:
                f["yaml"].append({"page": pg.rel, "problem": "doppelte Keys: " + ", ".join(sorted(set(pg.dupe_keys)))})
            for key, val in pg.fm.items():
                if isinstance(val, str) and re.match(r"^\d{4}-\d{2}-\d{2}T", val) and f"{key}: {val}" in pg.fm_text:
                    f["yaml"].append({"page": pg.rel, "problem": f"unquotierter ISO-Timestamp in `{key}`"})
        for t in sorted(pg.links):
            if t not in names and t in partner:
                partner_links[t] += 1
            elif t not in names and not re.search(r"\.\w{2,4}$", t):
                f["broken"].append({"page": pg.rel, "target": t})
                broken_targets[t] += 1
        if slug not in inbound and pg.type != "source" and pg.status not in STATUS_EXCLUDED:
            f["orphans"].append({"page": pg.rel})
        for rtype, t in pg.relations:
            if rtype == "?":
                f["relations"].append({"page": pg.rel, "problem": f"unlesbare Relation: {t}"})
            elif rtype not in RELATION_TYPES:
                f["relations"].append({"page": pg.rel, "problem": f"unbekannter Relationstyp `{rtype}`"})
            elif t not in v.pages:
                f["relations"].append({"page": pg.rel, "problem": f"`{rtype}` zeigt auf fehlende Seite [[{t}]]"})
        for rtype, t in pg.relations:
            if rtype == "supersedes" and t in v.pages:
                old = v.pages[t]
                if old.superseded_by != slug or old.status == "active":
                    f["supersession"].append({"page": old.rel, "superseded_by": slug,
                                              "problem": "Rückverweis `superseded_by` oder Status fehlt",
                                              "autofix": True})
        if pg.superseded_by and pg.superseded_by not in v.pages:
            f["supersession"].append({"page": pg.rel, "problem": f"`superseded_by` zeigt auf fehlende Seite [[{pg.superseded_by}]]"})
        lc = v.lifecycle(pg)
        if pg.status in FADEABLE and not pg.superseded_by and lc["retention"] < v.cfg["fade_threshold"]:
            f["fading"].append({"page": pg.rel, "retention": lc["retention"], "anchor": lc["anchor"], "autofix": True})
        if _should_revive(v, pg, lc):
            f["revive"].append({"page": pg.rel, "retention": lc["retention"], "autofix": True})
        if has_unresolved_conflict(pg.body):
            f["conflicts"].append({"page": pg.rel, "updated": pg.get("updated"), "confidence": pg.get("confidence"),
                                   "sources": len(pg.sources())})
        for rtype, t in pg.relations:
            if rtype == "contradicts" and t in v.pages and not tolerated(v, slug, t):
                other = v.pages[t]
                f["conflicts"].append({
                    "page": pg.rel, "other": other.rel,
                    "vorschlag": _conflict_proposal(v, pg, other)})
        q = v.quality(pg)
        if q < 0.5 and pg.status not in STATUS_EXCLUDED:
            f["quality"].append({"page": pg.rel, "quality": q})
    if partner_links:
        f["partner"].append({"problem": "Links auf Seiten im Partner-Vault (Kandidaten für /brücke)",
                             "targets": len(partner_links), "links": sum(partner_links.values())})
    for t, n in broken_targets.most_common():
        if n >= 2:
            f["consolidation"].append({"kind": "fehlende Seite", "target": t, "referenced_by": n})
    # Entwürfe, die zu lange ohne Entscheidung liegen (undatierte werden nicht gemeldet)
    for pg in v.pages.values():
        created = parse_date(str(pg.get("created", "") or ""))
        if pg.status == "draft" and created and (TODAY - created).days > v.cfg["draft_decision_days"]:
            f["consolidation"].append({"kind": "Entwurf ohne Entscheidung", "page": pg.rel,
                                       "created": created.isoformat(), "tage": (TODAY - created).days})
    referenced = set()
    for pg in v.pages.values():
        for s in pg.sources():
            referenced.add(os.path.basename(str(s)).removesuffix(".md").lower())
        referenced |= pg.links
        for m in re.findall(r"raw/[^\s\]\)\"']+", pg.body + pg.fm_text):
            referenced.add(os.path.basename(m).removesuffix(".md").lower())
    for p in sorted(glob.glob(os.path.join(v.root, "raw", "*.md"))):
        if os.path.basename(p)[:-3].lower() not in referenced:
            f["working"].append({"page": os.path.relpath(p, v.root), "problem": "Rohquelle ohne Source-Page"})
    return f


def _should_revive(v, pg, lc):
    """Verblasste Seite nur wiederbeleben, wenn sie nach `updated`/`confirmed` tatsächlich wieder gelesen wurde."""
    if pg.status != "faded" or lc["retention"] < v.cfg["revive_threshold"]:
        return False
    last = v.access().get(pg.slug.lower(), (None, 0))[0]
    marks = [d for d in (parse_date(pg.get("updated")), parse_date(pg.get("confirmed"))) if d]
    return bool(last) and (not marks or last > max(marks))


def tolerated(v, a, b):
    """True, wenn Seite a `tolerates [[b]]` trägt oder b `tolerates [[a]]` (Slugs, kleingeschrieben)."""
    a, b = a.lower(), b.lower()
    return any(rt == "tolerates" and t == other
               for x, other in ((a, b), (b, a)) if x in v.pages
               for rt, t in v.pages[x].relations)


def _conflict_proposal(v, a, b):
    def weight(pg):
        lc = v.lifecycle(pg)
        d = parse_date(pg.get("updated")) or dt.date.min
        return (d, lc["confidence_score"], lc["sources"])
    wa, wb = weight(a), weight(b)
    winner = a if wa >= wb else b
    return {"wahrscheinlicher": winner.slug,
            "begruendung": f"neuer ({max(wa[0], wb[0])}), Confidence {max(wa[1], wb[1])}, Quellen {max(wa[2], wb[2])}"}


# ---------------------------------------------------------------- Befehle

def cmd_lint(a):
    v = Vault(a.vault)
    f = lint(v)
    stats = Counter(pg.status for pg in v.pages.values())
    types = Counter(pg.type for pg in v.pages.values())
    report = {"pages": len(v.pages), "status": dict(stats), "types": dict(types),
              "last_lint": str(last_op_date(v.root, "lint")), "findings": {k: val for k, val in f.items()}}
    if a.json:
        print(json.dumps(report, ensure_ascii=False, indent=1))
        return
    print(f"Mycel-Lint: {len(v.pages)} Seiten · Status {dict(stats)} · letzter Lint {report['last_lint']}")
    for k, items in f.items():
        print(f"\n## {k} ({len(items)})")
        for it in items[: a.limit]:
            print("  - " + json.dumps(it, ensure_ascii=False))
        if len(items) > a.limit:
            print(f"  … {len(items) - a.limit} weitere (--limit / --json)")


def heal_plan(v, yaml_quotes=False):
    """Sichere, umkehrbare Selbstheilung: Supersession-Rückverweise, Verblassen, Wiederbeleben,
    optional unquotierte ISO-Timestamps quoten."""
    plan = defaultdict(dict)
    if yaml_quotes:
        for pg in v.pages.values():
            for key, val in pg.fm.items():
                if isinstance(val, str) and re.match(r"^\d{4}-\d{2}-\d{2}T", val) and f"{key}: {val}" in pg.fm_text:
                    plan[pg.rel][key] = val
    for slug, pg in v.pages.items():
        for rtype, t in pg.relations:
            if rtype == "supersedes" and t in v.pages:
                old = v.pages[t]
                if old.superseded_by != slug:
                    plan[old.rel]["superseded_by"] = f"[[{pg.slug}]]"
                if old.status == "active":
                    plan[old.rel]["status"] = "stale"
    for slug, pg in v.pages.items():
        if pg.rel in plan and "status" in plan[pg.rel]:
            continue
        lc = v.lifecycle(pg)
        if pg.status in FADEABLE and not pg.superseded_by and lc["retention"] < v.cfg["fade_threshold"]:
            plan[pg.rel]["status"] = "faded"
        elif _should_revive(v, pg, lc):
            plan[pg.rel]["status"] = "open" if pg.type == "question" else "active"
    return dict(plan)


def cmd_heal(a):
    v = Vault(a.vault)
    plan = heal_plan(v, yaml_quotes=a.yaml)
    if not a.apply:
        print(json.dumps({"dry_run": True, "plan": plan}, ensure_ascii=False, indent=1))
        return
    op = apply_changes(v.root, "heal", plan, a.note or "")
    print(json.dumps({"op_id": op, "changed": len(plan)}, ensure_ascii=False))


UNRESOLVED_RE = re.compile(r"\bungelöst\b", re.I)


def _block_line_flags(lines):
    """Pro Zeile: liegt sie in einem Widerspruchsblock? Block = ab Zeile mit **Widerspruch:** bis zur nächsten Überschrift (Leerzeilen beenden ihn nicht)."""
    inside, flags = False, []
    for ln in lines:
        if "**Widerspruch:**" in ln:
            inside = True
        elif re.match(r"#{1,6}\s", ln):  # shortcut: ein `# `-Kommentar in einem Codeblock beendet den Block; ausbauen, falls Blöcke je Code enthalten
            inside = False
        flags.append(inside)
    return flags


def has_unresolved_conflict(body):
    lines = body.split("\n")
    return any(f and UNRESOLVED_RE.search(ln) for ln, f in zip(lines, _block_line_flags(lines)))


def _open_block_rewrite(body):
    """Ganzes Wort `ungelöst` nur innerhalb von Widerspruchsblöcken ersetzen."""
    lines = body.split("\n")
    for i, f in enumerate(_block_line_flags(lines)):
        if f:
            lines[i] = UNRESOLVED_RE.sub("bewusst offen (keep_both)", lines[i])
    return "\n".join(lines)


def cmd_tolerate_existing(a):
    """Einmalige Migration: alle gemeldeten Widersprüche als bewusst tolerierte keep_both-Entscheidung markieren."""
    v = Vault(a.vault)
    plan, pairs = defaultdict(dict), set()
    for c in lint(v)["conflicts"]:
        if "other" in c:
            pair = frozenset((c["page"], c["other"]))
            if pair in pairs:
                continue
            pairs.add(pair)
            for me, other in ((c["page"], c["other"]), (c["other"], c["page"])):
                pg = v.pages[os.path.basename(me).removesuffix(".md").lower()]
                cur = pg.fm.get("relations") or []
                rels = plan[me].get("relations") or [str(x) for x in ([cur] if isinstance(cur, str) else cur)]
                link = f"tolerates [[{os.path.basename(other).removesuffix('.md')}]]"
                if link not in rels:
                    plan[me]["relations"] = rels + [link]
        else:
            pg = v.pages[os.path.basename(c["page"]).removesuffix(".md").lower()]
            plan[c["page"]]["__body__"] = _open_block_rewrite(pg.body)
    blocks = sum("__body__" in u for u in plan.values())
    op = apply_changes(v.root, "tolerate", dict(plan), a.note or "") if a.apply and plan else None
    if op:
        _append_log(v.root, [
            f"## [{TODAY.isoformat()}] tolerate | Bestehende Widersprüche als bewusst toleriert markiert",
            f"- Operation: {op}", f"- Paare: {len(pairs)}", f"- Blöcke: {blocks}", f"- Notiz: {a.note or ''}",
            f"- Rückgängig: mycel.py revert <vault> {op}"])
    print(json.dumps({"pairs": len(pairs), "blocks": blocks, "op": op}, ensure_ascii=False))
    if a.verbose:
        for pair in sorted(tuple(sorted(x)) for x in pairs):
            print(f"{pair[0]} ↔ {pair[1]}", file=sys.stderr)
        for rel, u in sorted(plan.items()):
            if "__body__" in u:
                print(f"Block: {rel}", file=sys.stderr)


def _append_log(root, lines):
    p = os.path.join(root, "wiki", "log.md")
    old = read(p) if os.path.exists(p) else "# Wiki-Log\n"
    with open(p, "w", encoding="utf-8") as f:
        f.write(old.rstrip("\n") + "\n\n" + "\n".join(lines) + "\n")


def cmd_retention(a):
    v = Vault(a.vault)
    rows = [v.lifecycle(pg) for pg in v.pages.values()]
    if a.slug:
        rows = [r for r in rows if r["slug"].lower() in {s.lower() for s in a.slug}]
    rows.sort(key=lambda r: r["retention"])
    if a.below is not None:
        rows = [r for r in rows if r["retention"] < a.below]
    if a.json:
        print(json.dumps(rows[: a.limit], ensure_ascii=False, indent=1))
    else:
        for r in rows[: a.limit]:
            print(f"{r['retention']:.2f}  conf={r['confidence_score']:.2f}  {r['status']:<8} {r['decay']:<6} {r['path']}")


def cmd_search(a):
    v = Vault(a.vault)
    res = hybrid_search(v, " ".join(a.query), a.limit, include_faded=not a.no_faded)
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=1))
        return
    for r in res:
        flag = f" ⚠ überholt durch [[{r['superseded_by']}]]" if r["superseded_by"] else ""
        flag += f" ({r['status']})" if r["status"] != "active" else ""
        print(f"{r['score']:>6}  [[{r['slug']}]] — {r['summary']}  "
              f"[{'+'.join(r['streams'])} · R={r['retention']} · conf={r['confidence_score']}]{flag}")


def cmd_graph(a):
    v = Vault(a.vault)
    start = a.slug.lower()
    if start not in v.pages:
        sys.exit(f"Seite nicht gefunden: {a.slug}")
    edges = graph_edges(v)
    allowed = set(a.rel.split(",")) if a.rel else None
    seen, frontier = {start}, [start]
    print(f"[[{start}]]")
    for d in range(1, a.depth + 1):
        nxt = []
        for node in frontier:
            for nb, _, rtype in edges.get(node, ()):
                base = rtype.lstrip("~")
                if allowed and base not in allowed:
                    continue
                if not a.links and base == "links":
                    continue
                if nb in seen:
                    continue
                seen.add(nb)
                arrow = f"←{base}─" if rtype.startswith("~") else f"─{base}→"
                print("  " * d + f"{arrow} [[{nb}]]  (von [[{node}]])")
                nxt.append(nb)
        frontier = nxt


def cmd_supersede(a):
    v = Vault(a.vault)
    old, new = v.pages.get(a.old.lower()), v.pages.get(a.new.lower())
    if not old or not new:
        sys.exit("alte oder neue Seite nicht gefunden")
    existing = new.get("supersedes", [])
    existing = existing if isinstance(existing, list) else [existing]
    link = f"[[{old.slug}]]"
    plan = {old.rel: {"superseded_by": f"[[{new.slug}]]", "status": "stale"}}
    if link not in existing:
        plan[new.rel] = {"supersedes": existing + [link]}
    if not a.apply:
        print(json.dumps({"dry_run": True, "plan": plan}, ensure_ascii=False, indent=1))
        return
    print(json.dumps({"op_id": apply_changes(v.root, "supersede", plan, a.note or "")}, ensure_ascii=False))


def cmd_touch(a):
    record_access(a.vault, a.pages)


def record_access(vault, pages):
    d = state_dir(vault)
    ts = dt.datetime.now().isoformat(timespec="seconds")
    with open(os.path.join(d, "access.jsonl"), "a", encoding="utf-8") as f:
        for p in pages:
            f.write(json.dumps({"ts": ts, "page": p}, ensure_ascii=False) + "\n")


def cmd_scan(a):
    hits = 0
    for p in a.paths:
        files = [p] if os.path.isfile(p) else glob.glob(os.path.join(p, "**", "*.md"), recursive=True)
        for fn in files:
            for h in scan_text(read(fn, "ignore")):
                hits += 1
                print(f"{fn}:{h['line']}: {h['kind']} ({h['match']})")
    sys.exit(1 if hits else 0)


def cmd_revert(a):
    p = os.path.join(a.vault, "wiki", ".mycel", "audit.jsonl")
    entries = [json.loads(line) for line in read(p).splitlines() if line.strip()] if os.path.exists(p) else []
    if a.op_id == "list":
        for e in entries[-20:]:
            print(f"{e['id']}  {e['op']:<10} {len(e['changes'])} Änderungen  {e.get('note', '')}")
        return
    match = [e for e in entries if e["id"] == a.op_id]
    if not match:
        sys.exit(f"Operation nicht gefunden: {a.op_id}")
    plan, skipped = defaultdict(dict), []
    for c in reversed(match[0]["changes"]):
        plan[c["file"]][c["key"]] = c["before"]
    if not a.force:
        norm = lambda x: [str(i) for i in x] if isinstance(x, list) else None if x is None else str(x)
        for rel in list(plan):
            fm_lines, body = split_frontmatter(read(os.path.join(a.vault, rel)))
            cur = parse_frontmatter(fm_lines)[0]
            if any(norm(body if c["key"] == "__body__" else cur.get(c["key"])) != norm(c["after"])
                   for c in match[0]["changes"] if c["file"] == rel):
                del plan[rel]
                skipped.append(rel)
                print(f"übersprungen (seitdem geändert): {rel}", file=sys.stderr)
    op = apply_changes(a.vault, "revert", dict(plan), f"revert {a.op_id}") if plan else None
    print(json.dumps({"op_id": op, "skipped": skipped}, ensure_ascii=False))


def render_index(v):
    labels = [("source", "Sources"), ("entity", "Entities"), ("concept", "Concepts"), ("synthesis", "Synthesen"),
              ("procedure", "Prozeduren"), ("question", "Fragen")]
    out = ["---", "title: Wiki Index", f"updated: '{TODAY.isoformat()}'", "---", "",
           "# Wiki Index", "",
           "Statisch generiert von `mycel.py index` — nicht von Hand editieren. "
           "Für die Suche `mycel.py search` nutzen; dieser Index ist der menschenlesbare Katalog.", ""]
    faded = []
    for t, label in labels:
        rows = [pg for pg in v.pages.values() if pg.type == t]
        live = [pg for pg in rows if pg.status in ("active", "draft", "stub", "open") and not pg.superseded_by]
        faded += [pg for pg in rows if pg not in live and pg.status not in STATUS_EXCLUDED]
        if not live:
            continue
        out += [f"## {label} ({len(live)})", "", "| Seite | Zusammenfassung | Status | Aktualisiert |", "|---|---|---|---|"]
        for pg in sorted(live, key=lambda p: str(p.get("updated", "")), reverse=True):
            summary = str(pg.get("summary", "")).replace("|", "/")
            out.append(f"| [[{pg.slug}]] | {summary} | {pg.status} | {pg.get('updated', '')} |")
        out.append("")
    if faded:
        out += [f"## Verblasst, überholt & sonstige ({len(faded)})", "", "| Seite | Status | Überholt durch |", "|---|---|---|"]
        for pg in sorted(faded, key=lambda p: p.slug):
            sb = f"[[{pg.superseded_by}]]" if pg.superseded_by else ""
            out.append(f"| [[{pg.slug}]] | {pg.status} | {sb} |")
        out.append("")
    return "\n".join(out)


def write_index(v):
    with open(os.path.join(v.root, "wiki", "index.md"), "w", encoding="utf-8") as fh:
        fh.write(render_index(v))


def index_stale(vault):
    """Index älter als die jüngste Wiki-Seite? (Schreibwege wie das Cockpit tragen nicht selbst ein.)"""
    idx = os.path.join(vault, "wiki", "index.md")
    if not os.path.exists(idx):
        return True
    since = os.path.getmtime(idx)
    for t in WIKI_TYPES:
        d = os.path.join(vault, "wiki", t)
        if os.path.isdir(d) and any(f.endswith(".md") and os.path.getmtime(os.path.join(d, f)) > since for f in os.listdir(d)):
            return True
    return False


def cmd_index(a):
    v = Vault(a.vault)
    if a.write:
        write_index(v)
        print(f"wiki/index.md geschrieben ({len(v.pages)} Seiten)")
    else:
        print(render_index(v))


# ---------------------------------------------------------------- Hooks

def find_vault(start):
    d = os.path.abspath(start)
    while True:
        if os.path.isdir(os.path.join(d, "wiki")) and os.path.exists(os.path.join(d, "CLAUDE.md")):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            return None
        d = parent


def _wiki_rel(vault, path):
    if not path:
        return None
    full = path if os.path.isabs(path) else os.path.join(vault, path)
    full = os.path.abspath(full if full.endswith(".md") else full + ".md")
    rel = os.path.relpath(full, vault)
    parts = rel.split(os.sep)
    if len(parts) >= 3 and parts[0] == "wiki" and parts[1] in WIKI_TYPES:
        return rel
    return None


def _emit(event, text):
    if text:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}, ensure_ascii=False))


def hook_session_start(vault):
    v = Vault(vault)
    msgs = []
    state_p = os.path.join(state_dir(vault), "state.json")
    try:
        state = json.loads(read(state_p))
    except (OSError, json.JSONDecodeError):
        state = {}
    if v.cfg.get("auto_fade") and state.get("last_heal") != TODAY.isoformat():
        plan = heal_plan(v)
        if plan:
            op = apply_changes(vault, "heal", plan, "auto (SessionStart)")
            counts = Counter(u.get("status", "superseded_by") for u in plan.values())
            msgs.append(f"Mycel-Selbstheilung: {dict(counts)} (rückgängig: `mycel.py revert {vault} {op}`)")
        state["last_heal"] = TODAY.isoformat()
        with open(state_p, "w", encoding="utf-8") as fh:
            json.dump(state, fh)
    if index_stale(vault):
        write_index(Vault(vault))  # neu laden: die Selbstheilung kann Status geändert haben
        msgs.append("Mycel: wiki/index.md neu erzeugt (Seiten waren neuer als der Index).")
    last = last_op_date(vault, "lint")
    if last is None or (TODAY - last).days > v.cfg["lint_reminder_days"]:
        msgs.append(f"Mycel: letzter /wiki-lint am {last or 'nie'} — fällig (Rhythmus {v.cfg['lint_reminder_days']} Tage).")
    if msgs:
        return "\n".join(msgs)
    return None


def hook_post_tool(vault, tool, inp):
    paths = []
    if tool in ("Read",):
        paths = [inp.get("file_path")]
    elif tool.endswith("read_note") or tool.endswith("read_note_lines"):
        paths = [inp.get("path")]
    elif tool.endswith("read_multiple_notes"):
        paths = inp.get("paths") or []
    if paths:
        rels = [r for r in (_wiki_rel(vault, p) for p in paths) if r]
        # Massenlesen (Inventur) ist keine Nutzung — sonst würde jeder Lint das Vergessen zurücksetzen
        if rels and len(rels) <= 5:
            record_access(vault, rels)
        return None
    if tool in ("Write", "Edit", "MultiEdit"):
        fp = inp.get("file_path", "")
        full = os.path.abspath(fp)
        rel = os.path.relpath(full, vault)
        if not (rel.startswith("wiki" + os.sep) or rel.startswith("raw" + os.sep)) or not os.path.isfile(full):
            return None
        text = read(full, "ignore")
        notes = []
        hits = scan_text(text)
        if hits:
            kinds = ", ".join(sorted({f"{h['kind']} (Zeile {h['line']})" for h in hits}))
            notes.append(f"⚠ Datenschutz-Filter: {rel} enthält mögliche Zugangsdaten/PII: {kinds}. "
                         "Vor dem Weiterarbeiten entfernen oder als falsch-positiv bestätigen.")
        wiki_rel = _wiki_rel(vault, full)
        if wiki_rel:
            fm, _ = split_frontmatter(text)
            data, dupes = parse_frontmatter(fm)
            if fm is None:
                notes.append(f"{rel}: kein Frontmatter.")
            if dupes:
                notes.append(f"{rel}: doppelte Frontmatter-Keys {sorted(set(dupes))} — YAML bricht still.")
            if tool == "Write" and fm is not None:
                v = Vault(vault)
                slug = os.path.basename(full)[:-3].lower()
                query = f"{data.get('title', '')} {data.get('summary', '')}"
                similar = [r["slug"] for r in hybrid_search(v, query, 6) if r["slug"].lower() != slug][:4]
                if similar:
                    notes.append(f"Mycel: [[{slug}]] geschrieben. Überschneidung prüfen (Supersession/Widerspruch/Relation): "
                                 + ", ".join(f"[[{s}]]" for s in similar))
        return "\n".join(notes) or None
    return None


def cmd_hook(a):
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return
    try:
        event = payload.get("hook_event_name", "")
        inp = payload.get("tool_input") or {}
        hint = inp.get("file_path") or payload.get("cwd") or os.getcwd()
        vault = find_vault(os.path.dirname(hint) if os.path.isfile(hint) else hint) or find_vault(payload.get("cwd") or os.getcwd())
        if not vault:
            return
        if event == "SessionStart":
            _emit("SessionStart", hook_session_start(vault))
        elif event == "PostToolUse":
            _emit("PostToolUse", hook_post_tool(vault, payload.get("tool_name", ""), inp))
    except Exception as e:  # Hooks dürfen nie die Session blockieren
        print(f"mycel hook: {e}", file=sys.stderr)


# ---------------------------------------------------------------- CLI

def main(argv=None):
    ap = argparse.ArgumentParser(prog="mycel.py", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)

    def add(name, fn, vault=True):
        p = sub.add_parser(name)
        if vault:
            p.add_argument("vault", nargs="?", default=".")
        p.set_defaults(fn=fn)
        return p

    p = add("lint", cmd_lint); p.add_argument("--json", action="store_true"); p.add_argument("--limit", type=int, default=25)
    p = add("heal", cmd_heal); p.add_argument("--apply", action="store_true"); p.add_argument("--yaml", action="store_true"); p.add_argument("--note")
    p = add("tolerate-existing", cmd_tolerate_existing); p.add_argument("--apply", action="store_true"); p.add_argument("--note"); p.add_argument("--verbose", action="store_true")
    p = add("retention", cmd_retention); p.add_argument("--json", action="store_true")
    p.add_argument("--limit", type=int, default=30); p.add_argument("--below", type=float); p.add_argument("--slug", nargs="*")
    p = sub.add_parser("search"); p.add_argument("vault"); p.add_argument("query", nargs="+")
    p.add_argument("--limit", type=int, default=10); p.add_argument("--json", action="store_true")
    p.add_argument("--no-faded", action="store_true"); p.set_defaults(fn=cmd_search)
    p = sub.add_parser("graph"); p.add_argument("vault"); p.add_argument("slug")
    p.add_argument("--depth", type=int, default=2); p.add_argument("--rel"); p.add_argument("--links", action="store_true")
    p.set_defaults(fn=cmd_graph)
    p = sub.add_parser("supersede"); p.add_argument("vault"); p.add_argument("old"); p.add_argument("new")
    p.add_argument("--apply", action="store_true"); p.add_argument("--note"); p.set_defaults(fn=cmd_supersede)
    p = sub.add_parser("touch"); p.add_argument("vault"); p.add_argument("pages", nargs="+"); p.set_defaults(fn=cmd_touch)
    p = sub.add_parser("scan"); p.add_argument("paths", nargs="+"); p.set_defaults(fn=cmd_scan)
    p = sub.add_parser("revert"); p.add_argument("vault"); p.add_argument("op_id", help="Operations-ID oder `list`")
    p.add_argument("--force", action="store_true", help="auch seitdem geänderte Dateien zurücksetzen")
    p.set_defaults(fn=cmd_revert)
    p = add("index", cmd_index); p.add_argument("--write", action="store_true")
    p = sub.add_parser("hook"); p.set_defaults(fn=cmd_hook)
    a = ap.parse_args(argv)
    a.fn(a)


if __name__ == "__main__":
    main()
