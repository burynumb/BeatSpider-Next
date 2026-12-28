import { filterPlaylists, playlistListHTML } from "./renderers.js";

const $ = (id) => document.getElementById(id);

export function initializePlaylistPicker({ on, api, add, move }) {
  const dialog = $("addPlaylistDialog");
  const list = $("addPlaylistList");
  const name = $("newPlaylistName");
  const search = $("addPlaylistSearch");
  const confirm = $("confirmAddPlaylist");
  let request;
  let creating, target, saving;

  function showError(message = "") {
    $("addPlaylistError").textContent = message;
    $("addPlaylistError").classList.toggle("hidden", !message);
  }
  function updateAction() {
    showError();
    confirm.disabled = creating ? !name.value.trim() : !target;
    if (request.moving) {
      confirm.textContent = creating ? "新建并移动" : "确认移动";
      const destination = creating
        ? "将新建 .bplist 歌单。"
        : target
          ? `目标歌单为 ${target.file}。`
          : "请选择目标歌单。";
      $("addPlaylistHint").textContent =
        destination + "确认后立即移动，目标已有的歌曲会留在原歌单。";
      return;
    }
    confirm.textContent = creating ? "新建并加入" : "确认加入";
    $("addPlaylistHint").textContent = creating
      ? "新歌单将保存为 .bplist，可在“我的歌单”中查看。"
      : !target
        ? "请选择要加入的歌单。重复歌曲会自动跳过。"
        : target.file
          ? `将直接更新文件 ${target.file}`
          : "只加入当前草稿，已保存的文件不会改变。";
  }
  function renderChoices() {
    const matches = filterPlaylists(request.choices, search.value);
    if (!matches.includes(target)) target = null;
    list.innerHTML = matches.length
      ? playlistListHTML(matches, target?.file)
      : "<p>没有匹配的歌单，可以直接新建。</p>";
    updateAction();
  }
  function setMode(create) {
    creating = create;
    $("choosePlaylistMode").setAttribute("aria-pressed", String(!create));
    $("createPlaylistMode").setAttribute("aria-pressed", String(create));
    $("choosePlaylistPanel").classList.toggle("hidden", create);
    $("createPlaylistPanel").classList.toggle("hidden", !create);
    updateAction();
    (create ? name : search).focus();
  }

  on("choosePlaylistMode", "click", () => setMode(false));
  on("createPlaylistMode", "click", () => setMode(true));
  on("addPlaylistSearch", "input", renderChoices);
  on("newPlaylistName", "input", updateAction);
  on("newPlaylistName", "keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) confirm.click();
  });
  on("addPlaylistList", "click", (event) => {
    const button = event.target.closest("[data-open-playlist]");
    if (!button) return;
    target = request.choices.find(
      (p) => p.file === button.dataset.openPlaylist,
    );
    list
      .querySelector('[aria-current="true"]')
      ?.setAttribute("aria-current", "false");
    button.setAttribute("aria-current", "true");
    updateAction();
  });
  on("cancelAddPlaylist", "click", () => dialog.close());
  on("addPlaylistDialog", "cancel", (event) => {
    if (saving) event.preventDefault();
  });
  on("addPlaylistDialog", "close", () => {
    // A previous close event can arrive just after a new dialog was opened.
    if (!dialog.open) {
      request = null;
      target = null;
      list.replaceChildren();
    }
  });
  on("confirmAddPlaylist", "click", async () => {
    if (saving || confirm.disabled) return;
    saving = true;
    dialog.inert = true;
    const label = confirm.textContent;
    confirm.textContent = request.moving ? "正在移动…" : "正在加入…";
    try {
      const apply = request.moving ? move : add;
      await apply(
        request.songs,
        creating ? { title: name.value.trim() } : target,
      );
      dialog.close();
    } catch (error) {
      showError(error.message);
    } finally {
      saving = false;
      dialog.inert = false;
      confirm.textContent = label;
    }
  });

  return async function choosePlaylist(
    songs,
    { draft, currentFile, dirty, moving = false },
  ) {
    const pending = { songs, moving, choices: moving ? [] : [draft] };
    request = pending;
    target = null;
    search.value = "";
    name.value = "";
    $("addPlaylistTitle").textContent = moving
      ? "移动到其他歌单"
      : "加入我的歌单";
    $("addPlaylistCount").textContent = `已选 ${songs.length} 首`;
    dialog.showModal();
    setMode(false);
    list.innerHTML = "<p>正在读取歌单…</p>";
    try {
      const { playlists } = await api("listPlaylists");
      if (pending !== request || !dialog.open) return;
      const available = moving
        ? playlists.filter(
            (p) => p.file.toLowerCase() !== currentFile.toLowerCase(),
          )
        : playlists;
      request.choices.push(...available);
      if (!creating && !search.value && !target) {
        target = dirty ? draft : available.find((p) => p.file === currentFile);
        if (!available.length && !dirty) setMode(true);
      }
      renderChoices();
      list
        .querySelector('[aria-current="true"]')
        ?.scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (pending !== request || !dialog.open) return;
      renderChoices();
      showError("无法读取歌单列表：" + error.message);
    }
  };
}
