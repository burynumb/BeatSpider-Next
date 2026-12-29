import { escapeHTML as h, hasDuplicate } from "./renderers.js";

const $ = (id) => document.getElementById(id);

function copyRows(song, visible, folder) {
  const sources = song.localSources;
  const inScope = sources.filter((s) => !folder || s.folders.includes(folder));
  // Never preselect hidden songs or guess which of several copies to remove.
  const checked = visible && inScope.length === 1 ? inScope[0] : null;
  const rows = sources.map((source) => `
    <label>
      <input type="checkbox" value="${h(source.path)}" ${source === checked ? "checked" : ""}>
      <span class="tag">${source.type === "zip" ? "ZIP" : "文件夹"}</span>
      <span class="source-path">${h(source.path)}</span>
    </label>`);
  return `<section><strong>${h(song.name)}</strong>${rows.join("")}</section>`;
}

export async function chooseLibraryCopies(songs, visible, folder) {
  // Small, unambiguous selections fit in the native confirmation itself.
  if (
    songs.length <= 4 &&
    songs.every((s) => visible.has(s) && !hasDuplicate(s))
  )
    return songs.map((s) => ({ id: s.id, paths: [s.localSources[0].path] }));

  const dialog = $("libraryCopiesDialog");
  const list = $("libraryCopies");
  const all = $("selectAllCopies");
  list.innerHTML = songs
    .map((song) => copyRows(song, visible.has(song), folder))
    .join("");
  const boxes = list.querySelectorAll("input");
  function update() {
    const count = list.querySelectorAll("input:checked").length;
    all.checked = count === boxes.length;
    all.indeterminate = count > 0 && count < boxes.length;
    $("libraryCopyCount").textContent = `已选 ${count} / ${boxes.length} 份`;
    $("reviewLibraryCopies").disabled = !count;
  }
  all.onchange = () => {
    for (const box of boxes) box.checked = all.checked;
    update();
  };
  list.onchange = update;
  update();
  dialog.returnValue = "";
  dialog.showModal();
  list.scrollTop = 0;
  await new Promise((resolve) =>
    dialog.addEventListener("close", resolve, { once: true }),
  );
  const selections = [];
  if (dialog.returnValue === "review") {
    for (const [index, section] of [...list.children].entries()) {
      const paths = [...section.querySelectorAll("input:checked")].map(
        (box) => box.value,
      );
      if (paths.length) selections.push({ id: songs[index].id, paths });
    }
  }
  all.onchange = list.onchange = null;
  list.replaceChildren();
  return selections;
}
