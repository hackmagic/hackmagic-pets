#!/usr/bin/env python3
"""宠物云记忆/数字遗产持久化语义实测（纯内存 repo 模式）。

链路：注册 → 保存 profile → GET 一致 → 保存 memory → 列表包含
     → sync 增量更新 → legacy 打包/导入 → 重启后语义说明

用法：python server/tests/pet_memory_persist_check.py
"""
import json
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8080"
OK = 0
FAIL = 0


def check(name, ok, detail=""):
    global OK, FAIL
    if ok:
        OK += 1
        print(f"  PASS  {name}")
    else:
        FAIL += 1
        print(f"  FAIL  {name} {detail}")


def http(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            payload = r.read().decode()
            return r.status, json.loads(payload) if payload else {}
    except urllib.error.HTTPError as e:
        payload = e.read().decode()
        try:
            return e.code, json.loads(payload)
        except Exception:
            return e.code, {"raw": payload}


def main():
    email = f"petcheck_{int(time.time())}@test.local"
    code, reg = http("POST", "/api/auth/register",
                     {"email": email, "password": "pass1234", "nickname": "petcheck"})
    check("注册成功", code == 200 and "token" in reg, f"{code} {reg}")
    if code != 200:
        return 1
    token = reg["token"]

    # 1. 未保存时 GET profile -> 404
    code, _ = http("GET", "/api/pet/profile", token=token)
    check("未保存时 GET profile 返回 404", code == 404, f"code={code}")

    # 2. 保存 profile
    profile = {
        "pet_name": "小星",
        "model_id": "asset_1",
        "skin_id": "asset_4",
        "state": {"mood": "happy", "hunger": 20},
        "config": {"volume": 0.7, "theme": "starry"},
    }
    code, saved = http("POST", "/api/pet/profile", profile, token=token)
    check("保存 profile 成功", code == 200 and saved.get("profile", {}).get("pet_name") == "小星",
          f"{code} {saved}")

    # 3. GET 一致
    code, got = http("GET", "/api/pet/profile", token=token)
    check("GET profile 200", code == 200, f"code={code}")
    check("pet_name 一致", got.get("pet_name") == "小星", str(got))
    check("state 一致", got.get("state") == {"mood": "happy", "hunger": 20}, str(got.get("state")))
    check("config 一致", got.get("config") == {"volume": 0.7, "theme": "starry"},
          str(got.get("config")))
    check("model_id/skin_id 一致",
          got.get("model_id") == "asset_1" and got.get("skin_id") == "asset_4", str(got))
    check("updated_at 已回填", isinstance(got.get("updated_at"), int) and got["updated_at"] > 0,
          str(got.get("updated_at")))

    # 4. 保存 memory
    code, mem = http("POST", "/api/pet/memories",
                     {"memory_type": "fact", "content": "主人喜欢猫", "importance": 0.9},
                     token=token)
    check("保存 memory 成功", code == 200 and mem.get("memory", {}).get("content") == "主人喜欢猫",
          f"{code} {mem}")
    check("memory id 已生成", bool(mem.get("memory", {}).get("id")), str(mem))
    check("memory created_at 已回填",
          isinstance(mem.get("memory", {}).get("created_at"), int), str(mem))

    code, mem2 = http("POST", "/api/pet/memories",
                      {"memory_type": "emotion", "content": "今天很开心", "importance": 0.6},
                      token=token)
    check("第二条 memory 保存成功", code == 200, f"{code} {mem2}")

    # 5. 列表包含
    code, listed = http("GET", "/api/pet/memories", token=token)
    check("列表 200", code == 200, f"code={code}")
    check("count == 2", listed.get("count") == 2, str(listed.get("count")))
    contents = [m["content"] for m in listed.get("memories", [])]
    check("列表包含两条记忆", contents == ["主人喜欢猫", "今天很开心"], str(contents))
    check("importance 保持 0.9",
          listed["memories"][0].get("importance") == 0.9, str(listed["memories"][0]))

    # 6. sync 增量更新（保留原有字段）
    code, synced = http("POST", "/api/pet/sync", {"mood": "sleepy", "energy": 10}, token=token)
    check("sync 成功", code == 200, f"{code} {synced}")
    code, after = http("GET", "/api/pet/profile", token=token)
    check("sync 后 state 更新", after.get("state") == {"mood": "sleepy", "energy": 10},
          str(after.get("state")))
    check("sync 不丢 pet_name", after.get("pet_name") == "小星", str(after.get("pet_name")))
    check("sync 不丢 config", after.get("config") == {"volume": 0.7, "theme": "starry"},
          str(after.get("config")))

    # 7. 数字遗产打包
    code, legacy = http("POST", "/api/pet/legacy", {"pet_name": ""}, token=token)
    check("legacy 生成成功", code == 200, f"{code} {legacy}")
    lg = legacy.get("legacy", {})
    check("legacy 携带 pet_name", lg.get("pet_name") == "小星", str(lg.get("pet_name")))
    check("legacy memory_count == 2", lg.get("summary", {}).get("memory_count") == 2,
          str(lg.get("summary", {}).get("memory_count")))
    check("legacy 含 profile", lg.get("profile", {}).get("model_id") == "asset_1",
          str(lg.get("profile")))
    check("legacy_key 已返回", bool(legacy.get("legacy_key")), str(legacy.get("legacy_key")))

    # 8. 遗产导入到新用户
    email2 = f"petcheck2_{int(time.time())}@test.local"
    code, reg2 = http("POST", "/api/auth/register",
                      {"email": email2, "password": "pass1234", "nickname": "heir"})
    check("第二个用户注册成功", code == 200, f"{code}")
    token2 = reg2["token"]
    code, imported = http("POST", "/api/pet/legacy/import", {"legacy": lg}, token=token2)
    check("遗产导入成功", code == 200 and imported.get("imported") == 2, f"{code} {imported}")
    code, listed2 = http("GET", "/api/pet/memories", token=token2)
    check("导入后新用户记忆数 == 2", listed2.get("count") == 2, str(listed2.get("count")))

    print(f"\n结果：{OK} passed, {FAIL} failed")
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
