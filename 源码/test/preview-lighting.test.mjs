import test from "node:test";
import assert from "node:assert/strict";
import { lightingPreferences, lightingGate } from "../src/viewer/lighting.js";

// Fixtures captured from the unmodified WebGL player in a clean test profile.
const header = "UnityPrf\x00\x00\x01\x00\x00\x00\x10\x00";
const ticked = "\x0cstaticlights\xfe\x01\x00\x00\x00";
const ack = "\x1fstaticlightswarningacknowledged\xfe\x01\x00\x00\x00";
const prefs = (fields) => Uint8Array.from(Buffer.from(header + fields, "latin1"));

test("首次打开仅在最终确认时写入所选灯光，格式与原预览器一致", () => {
  const settings = lightingPreferences();
  assert.equal(settings.confirmed, false);
  assert.equal(settings.staticLights, false);
  assert.deepEqual(settings.confirm(true), prefs(ticked + ack));
  assert.deepEqual(settings.confirm(false), prefs(ack));
});

test("未确认就关掉旧版提示时保留勾选状态，修改后不覆盖其他设置", () => {
  const other = "\x03abc\xfe\x11\x00\x00\x00";
  const original = prefs(other + ticked);
  const settings = lightingPreferences(original);
  assert.equal(settings.confirmed, false);
  assert.equal(settings.staticLights, true);
  const saved = settings.confirm(false);
  assert.deepEqual(original, prefs(other + ticked));
  assert.deepEqual(saved, prefs(other + ticked.replace("\x01", "\x00") + ack));
  assert.equal(lightingPreferences(saved).confirmed, true);
  assert.equal(lightingPreferences(saved).staticLights, false);
});

test("已确认的原版设置无需重写或再次弹窗，未知格式不写入", () => {
  const file = { contents: prefs(ack), usedBytes: header.length + ack.length };
  const unity = {
    __unityIdbfsMount: { contents: {
      "41b0671840729477eb78d0971e7d8959": { contents: { PlayerPrefs: file } },
    } },
    monitorRunDependencies: lightingGate(assert.fail),
  };
  unity.monitorRunDependencies(1);
  unity.monitorRunDependencies(0);
  assert.equal(unity.monitorRunDependencies, null);
  assert.deepEqual(file.contents, prefs(ack));
  assert.throws(() => lightingPreferences(new Uint8Array(16)), /无法识别/);
});
