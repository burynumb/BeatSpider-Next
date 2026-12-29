// The pinned Unity build stores its WebGL preferences under the host page's
// stable directory. Its warning reads PlayerPrefs before opening the map.
const folder = "41b0671840729477eb78d0971e7d8959";
const header = Uint8Array.of(
  ...new TextEncoder().encode("UnityPrf"), 0, 0, 1, 0, 0, 0, 16, 0,
);
const acknowledged = "staticlightswarningacknowledged";
const lights = "staticlights";

// UnityPrf integer records use a length-prefixed ASCII key, 0xfe and an
// int32 in little-endian order. Leave every unrelated preference untouched.
function offset(text, key) {
  const index = text.indexOf(String.fromCharCode(key.length) + key + "\xfe", header.length);
  if (index < 0) return -1;
  const start = index + key.length + 2;
  return start + 4 <= text.length ? start : -1;
}

export function lightingPreferences(bytes = header) {
  if (!header.every((value, i) => bytes[i] === value))
    throw new Error("无法识别预览器的灯光设置");
  const text = new TextDecoder("latin1").decode(bytes);
  const ack = offset(text, acknowledged);
  const value = offset(text, lights);
  return {
    confirmed: ack >= 0 && bytes[ack] === 1,
    staticLights: value >= 0 && bytes[value] === 1,
    confirm(enabled) {
      const result = Array.from(bytes);
      function set(key, index, flag) {
        if (index < 0) {
          result.push(key.length, ...new TextEncoder().encode(key), 0xfe, flag, 0, 0, 0);
        } else {
          result[index] = flag;
        }
      }
      if (enabled || value >= 0) set(lights, value, Number(enabled));
      set(acknowledged, ack, 1);
      return Uint8Array.from(result);
    },
  };
}

function showNotice(initial, accept) {
  const dialog = document.getElementById("lighting");
  const title = document.getElementById("noticeTitle");
  const text = document.getElementById("noticeText");
  const input = document.getElementById("staticLights");
  const choice = input.closest("label");
  const next = document.getElementById("continue");
  const back = document.getElementById("revise");
  const warning = text.textContent;
  input.checked = initial;
  next.onclick = () => {
    if (choice.hidden) {
      dialog.close();
      accept(input.checked);
      return;
    }
    title.textContent = input.checked ? "已开启静态灯光" : "已关闭静态灯光";
    text.textContent = "播放时，随时可以点击画面右下角的灯光按钮切换。";
    choice.hidden = true;
    back.hidden = false;
    next.textContent = "确定";
    next.focus();
  };
  back.onclick = () => {
    choice.hidden = false;
    back.hidden = true;
    title.textContent = "闪光警告";
    text.textContent = warning;
    next.textContent = "我已了解";
    input.focus();
  };
  dialog.showModal();
}

// Wait for Unity to load its own filesystem. Hold startup before the first
// animated frame and resume only after the user's explicit confirmation.
export function lightingGate(notify) {
  return function monitorRunDependencies(remaining) {
    if (remaining || !this.__unityIdbfsMount) return;
    this.monitorRunDependencies = null;
    const file = this.__unityIdbfsMount.contents[folder]?.contents.PlayerPrefs;
    let settings;
    try {
      settings = lightingPreferences(file?.contents.subarray(0, file.usedBytes));
    } catch {
      // Leave an unfamiliar preferences file intact and prefer the fallback.
      this.addRunDependency("unsupported-preferences");
      notify("failed");
      return;
    }
    if (settings.confirmed) return;
    this.addRunDependency("lighting");
    notify("lighting");
    showNotice(settings.staticLights, (enabled) => {
      const bytes = settings.confirm(enabled);
      if (file) {
        // A previous visit may have changed the checkbox and then closed.
        const stream = { node: file };
        file.stream_ops.write(stream, bytes, 0, bytes.length, 0, false);
        file.stream_ops.close(stream);
      } else {
        const path = this.FS_createPath("/idbfs", folder, true, true);
        this.FS_createDataFile(path, "PlayerPrefs", bytes, true, true);
      }
      notify("confirmed");
      this.removeRunDependency("lighting");
    });
  };
}
