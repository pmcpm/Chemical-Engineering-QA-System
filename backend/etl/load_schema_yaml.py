# -*- coding: utf-8 -*-
"""
把 data/chem_core_schema_v1.0.yaml 导入 Neo4j 作为“本体元数据层”。

注意：
- 这是 ontology/schema 元数据，不是论文事实三元组。
- 与事实图(:KGEntity)-[:KG_RELATION]->(:KGEntity)并存，互不冲突。

导入结果（示例）：
  (:Schema {schema_id})
  (:SchemaModule {module_id, zh_label})
  (:SchemaEntityType {name, layer, module})
  (:SchemaRelationType {relation_id, zh_label, definition})

关系：
  (Schema)-[:HAS_MODULE]->(SchemaModule)
  (Schema)-[:HAS_ENTITY_TYPE]->(SchemaEntityType)
  (Schema)-[:HAS_RELATION_TYPE]->(SchemaRelationType)
  (SchemaRelationType)-[:DOMAIN_IS]->(SchemaEntityType)
  (SchemaRelationType)-[:RANGE_IS]->(SchemaEntityType)
  (SchemaEntityType)-[:BELONGS_TO_MODULE]->(SchemaModule)

用法：
  python -m backend.etl.load_schema_yaml
"""
from __future__ import annotations

from pathlib import Path

import yaml
from neo4j import GraphDatabase

from .. import config


def _driver():
    return GraphDatabase.driver(
        config.NEO4J_URI, auth=(config.NEO4J_USER, config.NEO4J_PASSWORD)
    )


def _ensure_constraints(session):
    session.run(
        "CREATE CONSTRAINT schema_id_unique IF NOT EXISTS FOR (s:Schema) REQUIRE s.schema_id IS UNIQUE"
    )
    session.run(
        "CREATE CONSTRAINT schema_module_id_unique IF NOT EXISTS FOR (m:SchemaModule) REQUIRE m.module_id IS UNIQUE"
    )
    session.run(
        "CREATE CONSTRAINT schema_entity_type_unique IF NOT EXISTS FOR (e:SchemaEntityType) REQUIRE e.name IS UNIQUE"
    )
    session.run(
        "CREATE CONSTRAINT schema_relation_type_unique IF NOT EXISTS FOR (r:SchemaRelationType) REQUIRE r.relation_id IS UNIQUE"
    )


def main() -> None:
    schema_path = Path(config.DATA_DIR) / "chem_core_schema_v1.0.yaml"
    if not schema_path.exists():
        raise FileNotFoundError(f"未找到 schema 文件: {schema_path}")

    data = yaml.safe_load(schema_path.read_text(encoding="utf-8"))
    schema_id = data.get("schema_id", "chem_core_schema")
    purpose = data.get("purpose", "")

    modules = data.get("core_modules", [])

    # 抽取实体类型（layer/module 归属）
    entity_rows = []
    for et in data.get("core_entity_types", {}).get("evidence_layer", []):
        entity_rows.append({"name": et, "layer": "L0_evidence_layer", "module": ""})
    for et in data.get("core_entity_types", {}).get("general_concepts", []):
        entity_rows.append({"name": et, "layer": "L1_general_concepts_layer", "module": ""})

    # L2 按模块细分
    layer_modules = data.get("layers", {}).get("L2_core_chemical_engineering_layer", {}).get("modules", {})
    for module_id, mod in layer_modules.items():
        for et in mod.get("entity_types", []):
            entity_rows.append({
                "name": et,
                "layer": "L2_core_chemical_engineering_layer",
                "module": module_id,
            })

    for et in data.get("core_entity_types", {}).get("qa_and_path", []):
        entity_rows.append({"name": et, "layer": "L3_qa_and_path_layer", "module": ""})

    # 去重
    uniq = {}
    for r in entity_rows:
        uniq[r["name"]] = r
    entity_rows = list(uniq.values())

    rel_rows = data.get("core_relation_types", [])

    drv = _driver()
    try:
        with drv.session() as session:
            _ensure_constraints(session)

            session.run(
                "MERGE (s:Schema {schema_id:$schema_id}) "
                "SET s.purpose=$purpose, s.updated_at=datetime()",
                schema_id=schema_id,
                purpose=purpose,
            )

            for m in modules:
                session.run(
                    "MERGE (mod:SchemaModule {module_id:$mid}) "
                    "SET mod.zh_label=$zh "
                    "WITH mod "
                    "MATCH (s:Schema {schema_id:$sid}) "
                    "MERGE (s)-[:HAS_MODULE]->(mod)",
                    mid=m.get("module_id", ""),
                    zh=m.get("zh_label", ""),
                    sid=schema_id,
                )

            session.run(
                "UNWIND $rows AS row "
                "MERGE (e:SchemaEntityType {name: row.name}) "
                "SET e.layer=row.layer, e.module=row.module "
                "WITH e,row "
                "MATCH (s:Schema {schema_id:$sid}) "
                "MERGE (s)-[:HAS_ENTITY_TYPE]->(e)",
                rows=entity_rows,
                sid=schema_id,
            )

            # 模块归属关系
            session.run(
                "UNWIND $rows AS row "
                "WITH row WHERE row.module <> '' "
                "MATCH (e:SchemaEntityType {name: row.name}) "
                "MATCH (m:SchemaModule {module_id: row.module}) "
                "MERGE (e)-[:BELONGS_TO_MODULE]->(m)",
                rows=entity_rows,
            )

            for rel in rel_rows:
                rid = rel.get("relation_id", "")
                session.run(
                    "MERGE (r:SchemaRelationType {relation_id:$rid}) "
                    "SET r.zh_label=$zh, r.definition=$defn "
                    "WITH r "
                    "MATCH (s:Schema {schema_id:$sid}) "
                    "MERGE (s)-[:HAS_RELATION_TYPE]->(r)",
                    rid=rid,
                    zh=rel.get("zh_label", ""),
                    defn=rel.get("definition", ""),
                    sid=schema_id,
                )

                for d in rel.get("domain", []) or []:
                    session.run(
                        "MATCH (r:SchemaRelationType {relation_id:$rid}) "
                        "MATCH (e:SchemaEntityType {name:$name}) "
                        "MERGE (r)-[:DOMAIN_IS]->(e)",
                        rid=rid,
                        name=d,
                    )
                for rg in rel.get("range", []) or []:
                    session.run(
                        "MATCH (r:SchemaRelationType {relation_id:$rid}) "
                        "MATCH (e:SchemaEntityType {name:$name}) "
                        "MERGE (r)-[:RANGE_IS]->(e)",
                        rid=rid,
                        name=rg,
                    )

        print("✅ schema YAML 导入完成")
        print(f"schema_id={schema_id}, modules={len(modules)}, entity_types={len(entity_rows)}, relation_types={len(rel_rows)}")
    finally:
        drv.close()


if __name__ == "__main__":
    main()
