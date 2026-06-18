# Data Layout

The public repository uses `src/mockData.ts` as the default demo dataset, so no
large corpus files are required for the frontend demo.

To run the real backend RAG pipeline, place the following files under `data/`.
These files are intentionally not committed because they can be large and may
contain copyrighted corpus text or local extraction metadata.

## Raw Passage Text

Path:

```text
data/cleaned_text_blocks.jsonl
```

Each line is one JSON object. Common fields:

| Field | Description |
| --- | --- |
| `source_block_id` | Stable passage/block id. |
| `text` / `document` | Cleaned source passage text. |
| `doi` | Source paper DOI when available. |
| `paper_title` | Source paper title. |
| `section` | Section heading. |
| `page_num` | Page or block index. |

## Knowledge Graph Import Tables

Path:

```text
data/import_tables_*/kg_nodes.csv
data/import_tables_*/kg_edges.csv
data/import_tables_*/kg_evidence.csv
```

### `kg_nodes.csv`

Used by `backend.etl.load_neo4j` to create `(:KGEntity)` nodes.

Important fields:

| Field | Description |
| --- | --- |
| `node_id` | Stable entity id. |
| `canonical_name` | Canonical entity name. |
| `neo4j_label` | Optional semantic label/type. |
| `aliases_json` | Optional aliases. |

### `kg_edges.csv`

Used by `backend.etl.load_neo4j` and `backend.etl.build_vector_index` to create
graph relations and the `chem_triples` vector collection.

Important fields:

| Field | Description |
| --- | --- |
| `edge_id` | Stable relation id. |
| `source_node_id` / `subject_node_id` | Source entity id. |
| `target_node_id` / `object_node_id` | Target entity id. |
| `source_name` / `subject` | Source entity text. |
| `target_name` / `object` | Target entity text. |
| `predicate` | Relation phrase. |
| `neo4j_relationship_type` | Normalized relation type. |
| `confidence_avg` | Aggregated confidence score. |
| `example_evidence_quote` | Representative supporting quote. |
| `dois_json` | DOI list for provenance. |

### `kg_evidence.csv`

Used by `backend.etl.build_vector_index` to create the `chem_passages` vector
collection.

Important fields:

| Field | Description |
| --- | --- |
| `source_block_id` | Passage/block id. |
| `text` / `document` | Evidence passage. |
| `doi` | Source DOI. |
| `paper_title` | Source paper title. |
| `section` | Section heading. |
| `page_num` | Page or block index. |

## Reasoning Chains

Path:

```text
data/reasoning_chains_clean_chain_level_*.jsonl
```

Used by `backend.etl.build_vector_index` to create the `chem_chains` vector
collection and by retrieval to display reusable reasoning chains.

Each line is one JSON object. Common fields:

| Field | Description |
| --- | --- |
| `id` | Chain id. |
| `question` | Chain-level question. |
| `chain_of_thought` / `steps` | Reasoning steps. |
| `final_conclusion` | Final conclusion. |
| `source` / `source_ids` | Provenance references. |
| `dependent_triples` / `based_on` | Referenced triple ids. |

## Ontology Schema

Path:

```text
data/chem_core_schema_v1.0.yaml
```

Optional. Used by `backend.etl.load_schema_yaml` to load ontology metadata into
Neo4j.

