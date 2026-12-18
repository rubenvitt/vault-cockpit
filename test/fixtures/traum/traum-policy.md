---
title: Traum-Policy (Fixture)
---

# Traum-Policy

## Erlaubt (abstrahiert)

Muster, Methoden, Werkzeug-Erkenntnisse ohne Kundenbezug.

## Deny-Begriffe (Treffer im Text → verwerfen)

ACME, Vorgang #, git.example, Musterkunde GmbH, , Projekt Nordlicht

## Gesperrt

Alles mit Kundenbezug.

## Deny-Quellmuster (Substring-Match auf aufgelöste raw-Pfade → verwerfen)

`raw/kunden/`, `/acme/`, `raw/intern-`

## Quellklassen, die nie Kandidaten sind

- `raw/privat-only/`
- `raw/secret/`
