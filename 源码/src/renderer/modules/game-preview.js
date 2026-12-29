import { icon } from "./icons.js";
import { duration, coverHTML } from "./renderers.js";
import { buildPreviewChart } from "./preview-chart.js";
import { createPreviewStage } from "./preview-stage.js";

const $ = (name) => document.getElementById("preview" + name);

function setButton(name, symbol, label, shortcut = "") {
  const button = $(name);
  button.innerHTML = icon(symbol);
  button.setAttribute("aria-label", label);
  button.title = label + shortcut;
}

// Each bar counts the notes in a short interval, so even a long intro can be
// spotted and skipped without decoding a second copy of the audio.
function densityTrack(notes, length) {
  const canvas = $("Density");
  const bars = new Uint32Array(256);
  for (const { time } of notes)
    if (time >= 0 && time < length)
      bars[Math.floor((time / length) * bars.length)]++;
  const max = Math.max(1, ...bars);
  canvas.width = 1024;
  canvas.height = 60;
  const ctx = canvas.getContext("2d");
  const shape = new Path2D();
  bars.forEach((count, i) => {
    const height = 4 + 52 * Math.sqrt(count / max);
    shape.rect(i * 4, 30 - height / 2, 3, height);
  });
  return (time) => {
    ctx.clearRect(0, 0, 1024, 60);
    ctx.fillStyle = "#44546e";
    ctx.fill(shape);
    ctx.fillStyle = "#6fe4cc";
    ctx.globalCompositeOperation = "source-atop";
    ctx.fillRect(0, 0, (time / length) * 1024, 60);
    ctx.globalCompositeOperation = "source-over";
  };
}

export function openGamePreview(song, folder) {
  const dialog = document.getElementById("gamePreview");
  if (dialog.open) return;
  const copy = $("Copy"),
    mode = $("Mode"),
    difficulty = $("Difficulty"),
    seek = $("Seek");
  const audio = new Audio();
  const session = new AbortController();
  const on = (el, event, fn) =>
    el.addEventListener(event, fn, { signal: session.signal });
  let url, frame, drawStage, drawTrack, firstNote, length, chart;
  let loading = false, generation = 0, viewer, ticket, timeout;
  const releaseTicket = (token) =>
    window.beatspider.invoke("releaseViewer", { token }).catch(() => {});

  $("Title").textContent = song.name;
  $("Artist").textContent = [
    song.subtitle,
    song.mapper && "谱师 " + song.mapper,
  ]
    .filter(Boolean)
    .join("  ·  ");
  $("Cover").innerHTML = coverHTML(song);
  copy.replaceChildren(
    ...song.localSources.map(({ path, type }, i) => {
      const option = new Option(
        `副本 ${i + 1} · ${type === "zip" ? "ZIP" : "文件夹"} · ${path}`,
        path,
      );
      option.title = path;
      return option;
    }),
  );
  copy.hidden = song.localSources.length < 2;
  const visible = song.localSources.filter(
    (s) => !folder || s.folders.includes(folder),
  );
  copy.value = (
    visible.find((s) => s.path === song.localPath) || visible[0]
  ).path;
  $("Speed").value = "1";
  mode.value = localStorage.getItem("previewMode") === "light" ? "light" : "arc";
  audio.volume = Number($("Volume").value);

  function render() {
    cancelAnimationFrame(frame);
    if (!dialog.open || !drawStage) return;
    const time = audio.currentTime;
    drawStage(time);
    drawTrack?.(time);
    seek.value = time;
    const clock = duration(time);
    if ($("Time").textContent !== clock) $("Time").textContent = clock;
    $("Skip").hidden = !length || time + 3 >= firstNote || firstNote >= length;
    if (!audio.paused && !audio.ended) frame = requestAnimationFrame(render);
  }
  function syncPlay() {
    const playing = !audio.paused && !audio.ended;
    setButton(
      "Play",
      playing ? "pause" : "play",
      playing ? "暂停" : "播放",
      " (空格)",
    );
    $("State").textContent =
      !length || playing ? "" : audio.ended ? "播放结束" : "已暂停";
    render();
  }
  function enableControls() {
    const disabled = loading || !length || !!audio.error;
    $("Play").disabled = $("Replay").disabled = seek.disabled = disabled;
    difficulty.hidden = !difficulty.options.length;
    difficulty.disabled = loading;
    copy.disabled = loading;
  }
  function fail(message) {
    loading = false;
    audio.pause();
    $("Skip").hidden = true;
    $("Message").textContent = message;
    enableControls();
  }
  async function play() {
    if ($("Play").disabled) return;
    try {
      await audio.play();
    } catch (error) {
      if (
        dialog.open &&
        error.name !== "AbortError" &&
        error.name !== "NotAllowedError"
      )
        fail("无法播放这首歌，请检查本地音频格式或文件是否完整");
    }
  }
  function toggle() {
    if (audio.paused) void play();
    else audio.pause();
  }
  function jump(time) {
    if (seek.disabled) return;
    audio.currentTime = Math.max(0, Math.min(time, length));
    render();
  }
  function release() {
    audio.pause();
    cancelAnimationFrame(frame);
    if (url) {
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
      url = null;
    }
  }
  function setTrack(resume) {
    if (!Number.isFinite(audio.duration) || audio.duration <= 0)
      return fail("无法获取歌曲时长，请检查本地音频文件");
    loading = false;
    length = audio.duration;
    seek.max = length;
    $("Duration").textContent = duration(length);
    drawTrack = densityTrack(chart.notes, length);
    $("Message").textContent = "";
    enableControls();
    syncPlay();
    if (resume) void play();
  }

  function removeViewer() {
    clearTimeout(timeout);
    viewer?.remove();
    viewer = null;
    if (ticket) void releaseTicket(ticket);
    ticket = null;
  }
  function fallback() {
    mode.value = "light";
    void load(undefined, true);
  }
  async function openViewer(current) {
    $("Message").textContent = "正在准备 3D 预览…";
    const token = await window.beatspider.invoke("prepareViewer", {
      id: song.id,
      sourcePath: copy.value,
    });
    if (current !== generation || session.signal.aborted) {
      if (token) void releaseTicket(token);
      return;
    }
    if (!token) return fallback();
    ticket = token;
    const origin = "beatspider-viewer://player/";
    const params = new URLSearchParams({
      url: origin + token + ".zip",
      noProxy: "true",
      autoPlay: "true",
    });
    viewer = document.createElement("iframe");
    viewer.title = "ArcViewer 3D 游玩预览";
    viewer.sandbox = "allow-scripts allow-same-origin";
    viewer.allow = "autoplay";
    viewer.src = origin + "index.html?" + params;
    $("Viewer").replaceChildren(viewer);
    timeout = setTimeout(fallback, 45000);
  }
  on(window, "message", (event) => {
    if (!viewer || event.source !== viewer.contentWindow ||
        event.origin !== "beatspider-viewer://player") return;
    if (loading && Number.isInteger(event.data)) {
      const status = event.data === 100
        ? "正在载入本地谱面…"
        : `正在加载 3D 预览 · ${event.data}%`;
      $("Message").textContent = status;
      return;
    }
    switch (event.data) {
      case "lighting":
        clearTimeout(timeout);
        loading = false;
        $("Message").textContent = "";
        break;
      case "confirmed":
        loading = true;
        $("Message").textContent = "正在载入本地谱面…";
        timeout = setTimeout(fallback, 45000);
        break;
      case "ready":
        clearTimeout(timeout);
        $("Message").textContent = "";
        loading = false;
        copy.disabled = false;
        viewer.focus();
        break;
      case "failed": fallback(); break;
      case "close": dialog.close(); break;
      case "expand": expand(!dialog.classList.contains("expanded")); break;
    }
  });

  async function load(index, autoFallback = false) {
    const current = ++generation;
    removeViewer();
    dialog.classList.toggle("arc", mode.value === "arc");
    const switching = index !== undefined && !!url;
    const resume = !switching || !audio.paused;
    loading = true;
    audio.pause();
    $("Message").textContent = switching
      ? "正在切换难度…"
      : "正在读取本地谱面…";
    $("Skip").hidden = true;
    if (!switching) {
      release();
      chart = drawStage = drawTrack = null;
      length = 0;
      difficulty.replaceChildren(new Option("正在加载…", ""));
      $("Stage").width = $("Density").width = 1;
      $("Time").textContent = $("Duration").textContent = "0:00";
      $("State").textContent = $("Stats").textContent = "";
      setButton("Play", "play", "播放", " (空格)");
      seek.value = 0;
      copy.title = copy.value;
    }
    enableControls();
    try {
      if (mode.value === "arc") {
        await openViewer(current);
        return;
      }
      const result = await window.beatspider.invoke("previewSong", {
        id: song.id,
        sourcePath: copy.value,
        index,
        includeAudio: !switching,
      });
      if (!dialog.open || session.signal.aborted || current !== generation) return;
      const { difficulties, bpm } = result;
      difficulty.replaceChildren(
        ...difficulties.map(
          (d, i) =>
            new Option(
              `${d.characteristic} · ${d.difficulty.replace("ExpertPlus", "Expert+")}`,
              i,
            ),
        ),
      );
      difficulty.value = result.index;
      chart = buildPreviewChart(result);
      const { notes, bombs, walls, arcs } = chart;
      firstNote = Math.min(
        ...[notes, bombs, walls, arcs].map((list) => list[0]?.time ?? Infinity),
      );
      if (!Number.isFinite(firstNote))
        throw new Error("这个难度没有可预览的方块或障碍物，请切换难度");
      drawStage = createPreviewStage(
        $("Stage"),
        chart,
        difficulties[result.index],
        bpm,
      );
      $("Stats").textContent = `${bpm} BPM   ·   ${notes.length} 个方块`;
      if (autoFallback) $("Stats").textContent += "   ·   3D 暂不可用，已切换至轻量预览";
      if (switching) {
        setTrack(resume);
      } else {
        url = URL.createObjectURL(
          new Blob([result.audio], { type: result.mime }),
        );
        audio.src = url;
        audio.playbackRate = Number($("Speed").value);
        render();
      }
    } catch (error) {
      if (session.signal.aborted || !dialog.open || current !== generation) return;
      if (!url && difficulty.value === "") difficulty.replaceChildren();
      drawStage = null;
      length = 0;
      fail(error.message);
    }
  }

  function updateVolume() {
    const muted = audio.muted || !audio.volume;
    $("Volume").value = muted ? 0 : audio.volume;
    setButton("Mute", muted ? "mute" : "volume", muted ? "取消静音" : "静音");
  }
  function expand(full) {
    dialog.classList.toggle("expanded", full);
    setButton(
      "Expand",
      full ? "shrink" : "expand",
      full ? "还原大小" : "放大预览",
    );
  }
  on(audio, "loadedmetadata", () => {
    if (url && chart) setTrack(true);
  });
  on(audio, "play", syncPlay);
  on(audio, "pause", syncPlay);
  on(audio, "ended", syncPlay);
  on(audio, "seeked", render);
  on(audio, "error", () => {
    if (url) {
      release();
      length = 0;
      fail("本地音频无法播放，请检查文件格式或换一份副本");
    }
  });
  on(copy, "change", () => load());
  on(mode, "change", () => {
    localStorage.setItem("previewMode", mode.value);
    void load();
  });
  on(difficulty, "change", () => load(Number(difficulty.value)));
  on(seek, "input", () => jump(Number(seek.value)));
  on($("Skip"), "click", () => jump(firstNote - 1.2));
  on($("Speed"), "change", () => {
    audio.playbackRate = Number($("Speed").value);
  });
  on($("Volume"), "input", () => {
    audio.volume = Number($("Volume").value);
    audio.muted = false;
    updateVolume();
  });
  on($("Mute"), "click", () => {
    if (!audio.volume) audio.volume = 0.65;
    else audio.muted = !audio.muted;
    updateVolume();
  });
  on($("Stage"), "click", toggle);
  on($("Play"), "click", toggle);
  on($("Replay"), "click", () => {
    jump(0);
    void play();
  });
  on($("Expand"), "click", () =>
    expand(!dialog.classList.contains("expanded")),
  );
  on($("Close"), "click", () => dialog.close());
  on(dialog, "keydown", (e) => {
    if (mode.value === "arc") return;
    if (e.target.tagName === "SELECT" || e.ctrlKey || e.altKey || e.metaKey)
      return;
    if (e.code === "Space") {
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if (
      e.target !== $("Volume") &&
      ["ArrowLeft", "ArrowRight"].includes(e.key)
    ) {
      e.preventDefault();
      jump(audio.currentTime + (e.key === "ArrowRight" ? 5 : -5));
    }
  });
  const observer = new ResizeObserver(render);
  observer.observe($("Stage"));
  function dispose() {
    session.abort();
    observer.disconnect();
    removeViewer();
    release();
    $("Cover").replaceChildren();
    copy.replaceChildren();
    $("Stage").width = $("Density").width = 1;
  }
  // Native "close" is queued. A fast reopen can otherwise receive the
  // previous session's event and dispose the new audio and canvas.
  on(dialog, "beforetoggle", (event) => {
    if (event.newState === "closed") dispose();
  });
  on(dialog, "close", () => {
    if (!dialog.open) dispose();
  });
  expand(false);
  updateVolume();
  dialog.showModal();
  void load();
}
