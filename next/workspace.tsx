import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  ArrowUpDown, BadgeCheck, Bookmark, CheckCheck, ChevronDown, CircleDashed,
  Columns2, Ellipsis, Folder, FolderOpen, FolderPlus, Folders, Grid2x2, Grid3x3,
  Images, Layers3, ListFilter, PanelLeft, Pin, Plus, Send, RefreshCw, RotateCcw, Undo2, Copy, FolderSearch,
  Search, Settings, Share2, Smartphone, Star, Tags, X, type LucideIcon
} from "lucide-react";

// Keep the existing renderer as the single owner of search, filters and selection.
function control<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing gallery control: " + id);
  return node as T;
}
function trigger(id: string) { control(id).click(); }
const folderSelect = control<HTMLSelectElement>("folderFilter");
const search = control<HTMLInputElement>("searchInput");
const classic = document.querySelector("header")!;
const main = document.querySelector("main")!;
const emptyHost = document.createElement("div");
const infoTabs = document.createElement("div");
control("infoContent").before(infoTabs);
const root = document.createElement("div");
root.id = "workspace";
emptyHost.id = "next-empty";
main.prepend(emptyHost);
document.body.prepend(root);
const styles = document.createElement("link");
styles.rel = "stylesheet";
styles.href = "next/workspace.css";
document.head.append(styles);

// Retain original listeners, values and focus on native inputs during React updates.
function Slot({ id }: { id: string }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = control(id);
    const marker = document.createComment(id);
    node.replaceWith(marker);
    host.current!.append(node);
    return () => { marker.replaceWith(node); };
  }, [id]);
  return <div className="slot" ref={host} />;
}

function Tool({ icon: Icon, label, onClick, active, children }: {
  icon: LucideIcon; label: string; onClick: () => void; active?: boolean; children?: ReactNode;
}) {
  return <button title={label} aria-label={label} aria-pressed={active} onClick={onClick}
    className="nx-tool"><Icon size={17} />{children}</button>;
}

const initial = { total: 0, visible: 0, selected: 0, best: 0, favorite: 0, secondary: 0,
  rejected: 0, red: 0, unreviewed: 0 };
type Counts = typeof initial;
const sections: [keyof Counts, string, string, LucideIcon][] = [
  ["total", "전체 이미지", "", Images],
  ["unreviewed", "미선별", "unreviewedButton", CircleDashed],
  ["best", "베스트", "bestFilterButton", Star],
  ["favorite", "1군", "favoriteFilterButton", BadgeCheck],
  ["secondary", "2군", "secondaryFilterButton", Bookmark],
  ["rejected", "버림", "rejectedOnlyButton", X]
];
const facets = [
  ["sourceTypeFilter", "분류"], ["modelFilter", "모델"],
  ["sizeFilter", "해상도"], ["orientationFilter", "비율"]
];
const active = (id: string) => control(id).classList.contains("is-active");
const num = (n: number) => n.toLocaleString("ko-KR");

function chooseFolder(value: string) {
  folderSelect.value = value;
  folderSelect.dispatchEvent(new Event("change"));
}

function Sidebar({ counts }: { counts: Counts }) {
  const selected = sections.find(([, , id]) => id && active(id))?.[2]
    || (active("duplicateOnlyButton") ? "duplicateOnlyButton" : "");
  return <aside className="next-side" aria-label="라이브러리">
    <div className="nx-group">
      <h3>라이브러리</h3>
      {sections.map(([key, title, id, Icon]) =>
        <button key={key} className={'nx-row ' + key} aria-pressed={selected === id}
          onClick={() => { if (id || selected) trigger(id || selected); }}>
          <Icon size={17} />{title}<small>{num(counts[key])}</small>
        </button>)}
      <button className="nx-row red" aria-pressed={active("redOnlyButton")}
        onClick={() => trigger("redOnlyButton")}>
        <Bookmark size={17} fill="currentColor" />Red만 보기<small>{num(counts.red)}</small>
      </button>
    </div>
    <div className="nx-group">
      <h3>열린 폴더<Tool icon={Plus} label="폴더 추가" onClick={() => trigger("addFolderButton")} /></h3>
      {folderSelect.length <= 1 && <button className="nx-row muted"
        onClick={() => trigger("multiFolderButton")}><Folders size={17}/>여러 폴더 열기</button>}
      {folderSelect.length > 1 && Array.from(folderSelect.options, opt =>
        <button key={opt.value} title={opt.title} className="nx-row"
          aria-pressed={opt.selected} onClick={() => chooseFolder(opt.value)}>
          {opt.selected ? <FolderOpen size={17}/> : <Folder size={17}/>}
          <span>{opt.text}</span>
        </button>)}
    </div>
    <div className="nx-group">
      <h3>관리</h3>
      <button className="nx-row" onClick={() => trigger("tagListButton")}><Tags size={17}/>태그 목록</button>
      <button className="nx-row" onClick={() => trigger("modelListButton")}><Layers3 size={17}/>모델 목록</button>
    </div>
    <div className="nx-side-bottom">
      <button className="nx-row" onClick={() => trigger("settingsButton")}><Settings size={17}/>설정</button>
    </div>
  </aside>;
}

function FilterOptions() {
  const switches: [string, string, string][] = [
    ["hideRejectedButton", "버림 숨기기", "is-rejected-hidden"],
    ["hideRedButton", "Red 숨기기", "is-red-hidden"],
    ["unreviewedHighlightButton", "미선별 강조", "is-active"]
  ];
  return <>
    <div className="nx-pop-title">상세 필터<Tool icon={RotateCcw} label="필터 초기화" onClick={() => trigger("resetFiltersButton")}/></div>
    {facets.map(([id, title]) => <label className="nx-select-row" key={id}>
      {title}<Slot id={id} />
    </label>)}
    <hr/>
    {switches.map(([id, title, name]) =>
      <label className="nx-check" key={id}>{title}
        <input type="checkbox" checked={control(id).classList.contains(name)}
          onChange={() => trigger(id)}/>
      </label>)}
  </>;
}
type Menu = "folders" | "share" | "more" | "filters";
function Inspector() {
  const [tab, setTab] = useState("basic");
  useLayoutEffect(() => {
    control("infoPanel").dataset.tab = tab;
  }, [tab]);
  const buttons: [string, string, LucideIcon][] = [
    ["viewerPinButton", "패널 고정", Pin], ["viewerUndoButton", "되돌리기", Undo2],
    ["closeButton", "닫기", X], ["copyPathButton", "경로 복사", Copy],
    ["openLocationButton", "원본 위치 열기", FolderSearch]
  ];
  return <>
    {buttons.map(([id, title, Icon]) =>
      createPortal(<Icon size={17} aria-label={title}/>, control(id), id))}
    {createPortal(<div className="nx-tabs">
      {[["basic", "기본 정보"], ["prompt", "프롬프트"], ["raw", "원본 메타"]].map(([key, label]) =>
        <button key={key} aria-pressed={tab === key} onClick={() => {
          if (key === "raw" || tab === "raw") trigger(key === "raw" ? "rawInfoButton" : "cleanInfoButton");
          setTab(key);
        }}>{label}</button>)}
    </div>, infoTabs)}
  </>;
}

function Workspace() {
  const [counts, setCounts] = useState(initial);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [settings, setSettings] = useState(false);
  const [, update] = useState(0);
  const currentFolder = folderSelect.selectedOptions[0];
  const choices = facets.filter(([id]) => control<HTMLSelectElement>(id).value);
  const empty = counts.total === 0 && folderSelect.length <= 1;
  const toggle = (name: Menu) => setMenu(menu === name ? null : name);
  function command(id: string, text: string, Icon: LucideIcon) {
    return <button className="nx-row" onClick={() => { setMenu(null); trigger(id); }}>
      <Icon size={16}/>{text}</button>;
  }
  useLayoutEffect(() => {
    const sync = () => update(n => n + 1);
    const observer = new MutationObserver(sync);
    for (const id of ["hideRejectedButton", "hideRedButton", "redOnlyButton",
      "unreviewedHighlightButton", "tagFilterButton"]) {
      observer.observe(control(id), { attributes: true, attributeFilter: ["class"] });
    }
    observer.observe(folderSelect, { childList: true });
    const mode = new MutationObserver(() => {
      setSettings(document.body.classList.contains("settings-mode"));
    });
    mode.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const status = (e: Event) => setCounts((e as CustomEvent<Counts>).detail);
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest(".nx-popup")) setMenu(null);
    };
    function keys(e: KeyboardEvent) {
      if (e.key === "Escape" && menu) {
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
      }
      if (e.ctrlKey && e.key.toLowerCase() === "f" && !settings &&
        !document.querySelector(".modal.is-open,.compare-viewer.is-open,.fullscreen-viewer.is-open")) {
        e.preventDefault();
        e.stopPropagation();
        search.focus();
        search.select();
      }
    }
    document.addEventListener("keydown", keys, true);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("library:status", status);
    return () => {
      observer.disconnect();
      mode.disconnect();
      document.removeEventListener("keydown", keys, true);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("library:status", status);
    };
  }, [menu, settings]);

  useEffect(() => {
    document.body.classList.toggle("side-off", collapsed);
  }, [collapsed]);

  return <>
    <div className="next-header">
      <div className="nx-top">
        <div className="nx-brand"><span><Images size={19}/></span>짤통 <small>Next</small></div>
        {settings ? <strong>설정</strong> : <>
          <Tool label={collapsed ? "사이드바 열기" : "사이드바 접기"} icon={PanelLeft} onClick={() => setCollapsed(!collapsed)}/>
          <div className="nx-search">
            <Search size={17}/><Slot id="searchScopeSelect"/><Slot id="searchInput" />
          </div>
          <div className="nx-spacer"/>
          <Tool label="새로고침" icon={RefreshCw} onClick={() => trigger("refreshButton")}/>
          <Tool label="선택 이미지 비교" icon={Columns2} onClick={() => trigger("compareViewButton")}>비교</Tool>
          <div className="nx-popup">
            <Tool icon={Share2} label="공유" active={menu==="share"} onClick={() => toggle("share")}>공유</Tool>
            {menu==="share" && <div className="nx-pop">
              {command("mobileShareButton", "폰 공유", Smartphone)}
              {command("discordSendButton", "Discord로 보내기", Send)}
            </div>}
          </div>
          <div className="nx-popup">
            <div className="nx-split">
              <button onClick={() => document.querySelector<HTMLElement>(".folder-button")!.click()}>
                <FolderOpen size={17}/>폴더 열기</button>
              <Tool label="폴더 열기 옵션" icon={ChevronDown} onClick={() => toggle("folders")}/>
            </div>
            {menu==="folders" && <div className="nx-pop">
              {command("multiFolderButton", "여러 폴더 열기", Folders)}
              {command("addFolderButton", "폴더 추가", FolderPlus)}
            </div>}
          </div>
        </>}
        {settings && <div className="nx-spacer"/>}
        <Tool label={settings ? "설정 닫기" : "설정"} icon={settings ? X : Settings} onClick={() => trigger("settingsButton")}/>
      </div>
      <div className="nx-bar">
        <strong title={currentFolder?.title}>{currentFolder?.value ? currentFolder.text.replace(/\s\(\d+\)$/, "") :
          sections.find(([, , id]) => id && active(id))?.[1] || (active("duplicateOnlyButton") ? "중복 이미지" : "전체 이미지")}</strong>
        <small>{num(counts.visible)}장</small>
        <div className="nx-spacer"/>
        <div className="nx-popup">
          <Tool label="상세 필터" icon={ListFilter} active={menu==="filters" || !!choices.length} onClick={() => toggle("filters")}>
            필터{choices.length > 0 && ' ' + choices.length}
          </Tool>
          <div className="nx-pop nx-filters" hidden={menu!=="filters"}><FilterOptions/></div>
        </div>
        <Slot id="tagFilter"/>
        <Tool label="필터 초기화" icon={RotateCcw} onClick={() => trigger("resetFiltersButton")}/>
        <i/><div className="nx-sort"><ArrowUpDown size={15}/><Slot id="sortSelect"/></div>
        <i/><div className="nx-size"><Grid3x3 size={15}/><Slot id="thumbSizeSlider"/><Grid2x2 size={15}/></div>
        <div className="nx-popup">
          <Tool label="관리 메뉴" icon={Ellipsis} onClick={() => toggle("more")}/>
          {menu==="more" && <div className="nx-pop">
            {command("selectAllButton", "전체 선택", CheckCheck)}
            {command("findDuplicatesButton", "중복 찾기", Search)}
            {command("duplicateOnlyButton", active("duplicateOnlyButton") ? "중복 필터 해제" : "중복만 보기", Layers3)}
            {command("clearCacheButton", "깨진 캐시 정리", RefreshCw)}
          </div>}
        </div>
      </div>
      {choices.length > 0 && <div className="nx-chips">
        {choices.map(([id,title]) => {
          const field = control<HTMLSelectElement>(id);
          const name = field.selectedOptions[0]?.text || field.value;
          return <button key={id} title={name} onClick={() => {
            field.value = "";
            field.dispatchEvent(new Event("change"));
          }}><span>{title} · {name}</span><X size={13}/></button>;
        })}
      </div>}
    </div>
    <Sidebar counts={counts}/>
    <Inspector/>
    {counts.visible === 0 && createPortal(<div className="nx-empty">
      {empty ? <>
        <img src="next/prints.png" alt="" draggable={false}/>
        <h2>이미지 폴더를 열어 선별을 시작하세요</h2>
        <div><button className="nx-primary" onClick={() => document.querySelector<HTMLElement>(".folder-button")!.click()}>
          <FolderOpen size={17}/>폴더 열기</button>
          <button onClick={() => trigger("multiFolderButton")}><Folders size={17}/>여러 폴더 열기</button>
        </div>
      </> : <>
        <Search size={34}/>
        <h2>{counts.total ? "조건에 맞는 이미지가 없어요" : "이 폴더에 이미지가 없어요"}</h2>
        {counts.total > 0 && <button onClick={() => trigger("resetFiltersButton")}>필터 초기화</button>}
      </>}
    </div>, emptyHost)}
  </>;
}

for (const id of ["viewerPinButton", "viewerUndoButton", "closeButton", "copyPathButton", "openLocationButton"]) {
  const node = control(id);
  node.title ||= node.getAttribute("aria-label") || node.textContent || "";
  node.replaceChildren();
}
flushSync(() => createRoot(root).render(<Workspace/>));
classic.hidden = true;
document.body.classList.add("next");
control("statusBar").append(control("countText"));
search.placeholder = "이미지, 태그, 프롬프트 검색";
search.setAttribute("aria-label", "검색어");
control("sortSelect").title = "정렬";
control("thumbSizeSlider").title = "썸네일 크기";

