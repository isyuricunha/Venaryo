# Brazilian Portuguese environment descriptions

The source of truth is the runtime configuration schema. Never hand-edit the generated MDX tables.

Run `node --import tsx scripts/gen-env-docs.ts --translation-catalog` to print rows with their stable `key`, optional environment variable, and exact `source` text. Add localized entries to a distinct range fragment named `runtime-START-END.json`. Each entry uses the configuration key and has two strings: `source` (exact English text observed in the catalog) and `translation` (the Portuguese description). Never translate API paths, environment variables, commands, placeholders, JSON keys, field values or examples. Retain the full meaning of all constraints and warnings.

The generator rejects duplicate translation ownership. If the underlying English description changes, its previous translation is considered stale and the current English text is displayed explicitly until it is reviewed. The bootstrap prose has a digest of its original source; bootstrap table values are read from the original English document.

Check coverage with `node --import tsx scripts/gen-env-docs.ts --translation-check`. Add `--require-complete` to fail when any description is stale, missing or no longer linked to the source. The localized page explicitly reports incomplete coverage and is not indexed until it is complete.
