// VidHub影视 module — same host interface as the Hongguo/Guazi/Niuniu
// modules: manifest.json + main.js, categories / catalogPage / search /
// detail / resolveMedia / suggestions / recommendations / rankings /
// cover / metadata.
//
// Ported from the user's Python TVBox source for https://vidhub.tv
// (MacCMS-style HTML): home + /vodshow/{cat}--------{page}---.html for
// catalog, /vodsearch/{key}-------------.html for search,
// /voddetail/{id}.html for detail (multi-line module-player-list blocks),
// and playback via /vodplay/{vod}-{sid}-{nid}.html -> iframe
// /player/?u=... -> /player/api/resolve.php?u=... returning {code,url}.
// The Python source's trailing monkey-patch that fetched an unrelated
// external file is deliberately NOT ported.

const siteBaseUrl = "https://vidhub.tv";
const userAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const mediaScheme = "vidhub://";
const numericIdPattern = /^[0-9]{1,32}$/;
const minuteMs = 60 * 1000;
const pageSize = 20;
const categoryDefs = [
  { id: "1", name: "电影" },
  { id: "2", name: "电视剧" },
  { id: "3", name: "综艺" },
  { id: "4", name: "动漫" },
  { id: "29", name: "短剧" },
  { id: "30", name: "纪录片" },
];
const rankingBoards = { "vidhub-hot": "home" };

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function truncate(text, limit) {
  const chars = Array.from(String(text || ""));
  return chars.length > limit ? chars.slice(0, limit).join("") : String(text || "");
}

function runeCount(text) {
  return Array.from(String(text || "")).length;
}

function parseInteger(text) {
  const value = parseInt(String(text || "").replace(/[^0-9-]/g, ""), 10);
  return Number.isNaN(value) ? 0 : value;
}

function cacheRead(key) {
  try {
    const raw = host.cacheGet(key);
    return raw === null || raw === undefined ? null : JSON.parse(raw);
  } catch (error) {
    return null;
  }
}

function cacheWrite(key, value, ttlMs) {
  try {
    host.cacheSet(key, JSON.stringify(value), ttlMs);
  } catch (error) {}
}

function sleepMs(ms) {
  if (typeof host.sleep === "function") {
    host.sleep(ms);
  }
}

// ---------- text / cover cleanup ----------

function decodeEntities(text) {
  return String(text || "")
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
    })
    .replace(/&#(\d+);/g, (match, dec) => {
      const code = parseInt(dec, 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
    })
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function cleanText(text) {
  return decodeEntities(String(text || "").replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function fixUrl(raw) {
  let url = decodeEntities(String(raw || "").trim()).replace(/\\\//g, "/");
  if (url === "") {
    return "";
  }
  if (url.startsWith("//")) {
    url = "https:" + url;
  } else if (url.startsWith("/")) {
    url = siteBaseUrl + url;
  }
  // 豆瓣图床 img1/img3 防盗链拒绝站外 Referer，img9 不拦，统一换过去。
  url = url.replace(/^https?:\/\/img\d+\.doubanio\.com\//i, "https://img9.doubanio.com/");
  return url;
}

function releaseStatusOf(remark) {
  if (/全集|完结|已完|全\d+集/.test(remark)) {
    return "finished";
  }
  if (/更新|连载|更新至/.test(remark)) {
    return "ongoing";
  }
  return "unknown";
}

function dramaOf(row, categoryName) {
  if (!isRecord(row)) {
    return null;
  }
  const sourceId = firstNonEmpty(row.vod_id);
  if (!numericIdPattern.test(sourceId)) {
    return null;
  }
  const title = truncate(cleanText(row.vod_name), 200);
  if (title === "") {
    return null;
  }
  const intro = cleanText(row.vod_content);
  const remark = cleanText(row.vod_remarks);
  const cover = fixUrl(row.vod_pic);
  const videoClass = cleanText(row.vod_class);
  const tags = videoClass === ""
    ? []
    : videoClass.split(/[/,，|]/).map((tag) => tag.trim()).filter((tag) => tag !== "" && runeCount(tag) <= 24).slice(0, 12);
  const drama = {
    id: host.dramaId(sourceId),
    source: host.source,
    sourceId,
    title,
    name: title,
    desc: intro,
    intro,
    cover,
    coverUrl: cover,
    categoryName: firstNonEmpty(categoryName, tags[0], "VidHub影视"),
    channelName: "VidHub影视",
    remark,
    badge: firstNonEmpty(remark, cleanText(row.vod_year)),
    totalEpisode: "",
    episodeCount: "",
    tags,
    releaseStatus: releaseStatusOf(remark),
    score: cleanText(row.vod_score),
    views: "",
    heat: "",
    onlineDate: "",
    year: cleanText(row.vod_year),
    area: cleanText(row.vod_area),
    actor: cleanText(row.vod_actor),
    director: cleanText(row.vod_director),
  };
  cacheWrite("drama:" + sourceId, drama, 30 * minuteMs);
  return drama;
}

function dramasFromList(rows, categoryName) {
  const items = [];
  const seen = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const drama = dramaOf(row, categoryName);
    if (drama !== null && !seen.has(drama.sourceId)) {
      seen.add(drama.sourceId);
      items.push(drama);
    }
  }
  return items;
}

// ---------- HTTP (ported _get: desktop UA, up to 3 attempts) ----------

function getText(url, options) {
  options = options || {};
  const headers = {
    "User-Agent": userAgent,
    Accept: options.accept || "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  };
  if (options.referer) {
    headers.Referer = options.referer;
  }
  if (options.xRequestedWith) {
    headers["X-Requested-With"] = "XMLHttpRequest";
  }
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    let ticket;
    if (typeof host.reserve === "function") {
      try {
        ticket = host.reserve({ url });
      } catch (error) {
        if (error && error.backoff) {
          throw error;
        }
        ticket = undefined;
      }
    }
    let response;
    try {
      response = host.fetch({
        method: "GET",
        url,
        headers,
        body: "",
        ticket,
        limit: 20 * 1024 * 1024,
        timeoutMs: 15000,
        followRedirects: true,
        anyStatus: true,
      });
    } catch (error) {
      if (error && error.backoff) {
        throw error;
      }
      lastError = error;
      sleepMs(800);
      continue;
    }
    const status = isRecord(response) && typeof response.status === "number" ? response.status : 200;
    const body = isRecord(response) ? String(response.body || "") : String(response || "");
    if (status >= 400) {
      lastError = new Error("VidHub影视请求失败（HTTP " + status + "）");
      sleepMs(800);
      continue;
    }
    return body;
  }
  throw new Error(
    "VidHub影视暂时不可达，请检查网络后重试" +
      (lastError ? "：" + truncate(String(lastError.message || lastError), 120) : "")
  );
}

// ---------- list parsing (ported _items / _pagecount) ----------

function parseItems(html, options) {
  options = options || {};
  const items = [];
  const seen = new Set();
  const push = (vid, name, videoClass, cover, remark) => {
    if (seen.has(vid)) {
      // 同一部先在文字榜出现时没封面，后面卡片带封面要补上。
      const existing = items.find((item) => item.vod_id === vid);
      if (existing && !existing.vod_pic && cover) {
        existing.vod_pic = fixUrl(cover);
      }
      if (existing && !existing.vod_remarks && remark) {
        existing.vod_remarks = cleanText(remark);
      }
      return;
    }
    const title = cleanText(name);
    if (title === "" || runeCount(title) > 100) {
      return;
    }
    const vc = cleanText(videoClass);
    if (options.noShort && vc === "短剧") {
      return;
    }
    if (options.onlyShort && vc !== "短剧") {
      return;
    }
    seen.add(vid);
    items.push({
      vod_id: vid,
      vod_name: truncate(title, 50),
      vod_pic: fixUrl(cover),
      vod_remarks: cleanText(remark),
      vod_class: vc,
    });
  };
  const coverOf = (block) => {
    // 封面地址不一定带图片扩展名（CDN 参数/avif/无扩展名），
    // 按懒加载属性取第一个像图片的地址，跳过占位图和 logo。
    const pattern = /(?:data-src|data-original|data-echo|data-lazy-src|src)=["']((?:https?:)?\/\/[^"']+|\/[^"']+)["']/gi;
    let match;
    while ((match = pattern.exec(block)) !== null) {
      const url = match[1].trim();
      if (/placeholder|loading|load\.gif|lazy|logo|default\.(?:jpg|png|gif)|blank|spacer/i.test(url)) {
        continue;
      }
      if (/\.(?:js|css)(?:\?|$)/i.test(url)) {
        continue;
      }
      return url;
    }
    const bg = /background(?:-image)?\s*:\s*url\(["']?((?:https?:)?\/\/[^"')]+)["']?\)/i.exec(block);
    return bg ? bg[1] : "";
  };
  const remarkOf = (block) => {
    const match = /class="[^"]*module-item-note[^"]*"[^>]*>([^<]+)</.exec(block) ||
      /class="[^"]*module-item-text[^"]*"[^>]*>([^<]+)</.exec(block) ||
      /<div[^>]*class="[^"]*(?:note|text|remark)[^"]*"[^>]*>([^<]+)</i.exec(block);
    return match ? match[1] : "";
  };
  const classOf = (block) => {
    const match = /video-class">([^<]+)</.exec(block);
    return match ? match[1] : "";
  };

  const starts = [];
  const blockPattern = /<div class="module-item">/g;
  let blockMatch;
  while ((blockMatch = blockPattern.exec(html)) !== null) {
    starts.push(blockMatch.index);
  }
  if (starts.length > 0) {
    for (let i = 0; i < starts.length; i++) {
      const block = html.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : starts[i] + 4000);
      const match = /href="(?:https?:\/\/[^"/]+)?\/voddetail\/(\d+)\.html"[^>]*title="([^"]*)"/.exec(block) ||
        /href="(?:https?:\/\/[^"/]+)?\/voddetail\/(\d+)\.html"[^>]*>([^<]{1,100})</.exec(block);
      if (match) {
        push(match[1], match[2], classOf(block), coverOf(block), remarkOf(block));
      }
    }
    return items;
  }
  const segMatch = /<div class="module-list module-line-list"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/.exec(html);
  const seg = segMatch ? segMatch[1] : html;
  const itemPattern = /href="(?:https?:\/\/[^"/]+)?\/voddetail\/(\d+)\.html"[^>]*title="([^"]*)"/g;
  let match;
  while ((match = itemPattern.exec(seg)) !== null) {
    const after = seg.slice(match.index, match.index + 1200);
    push(match[1], match[2], classOf(after), coverOf(after), remarkOf(after));
  }
  return items;
}

function pageCount(html, currentPage) {
  let maxPage = currentPage;
  const pattern = /\/vodshow\/\d+--------(\d+)---\.html/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const n = parseInt(match[1], 10);
    if (n > maxPage) {
      maxPage = n;
    }
  }
  if (/title="下一页"|class="[^"]*next[^"]*"/.test(html) && maxPage <= currentPage + 5) {
    maxPage = currentPage + 5;
  }
  return maxPage;
}

// ---------- categories / catalog / search ----------

function categoryNameOf(category) {
  if (category === "home") {
    return "推荐";
  }
  const found = categoryDefs.find((entry) => entry.id === category);
  return found ? found.name : "VidHub影视";
}

function categories() {
  return [{ id: "home", name: "推荐" }].concat(
    categoryDefs.map((entry) => ({ id: entry.id, name: entry.name }))
  );
}

function validCategory(category) {
  const key = String(category || "");
  return key === "home" || categoryDefs.some((entry) => entry.id === key);
}

function homeItems() {
  const cached = cacheRead("homeItems-v4");
  if (Array.isArray(cached) && cached.length > 0) {
    return cached;
  }
  const html = getText(siteBaseUrl);
  const items = dramasFromList(parseItems(html).slice(0, 50), "推荐");
  if (items.length === 0) {
    throw new Error("VidHub影视首页未返回可识别的影视");
  }
  cacheWrite("homeItems-v4", items, 5 * minuteMs);
  return items;
}

function catalogPage(page, category) {
  page = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
  const key = category === "" || category === undefined || category === null ? "home" : String(category);
  if (!validCategory(key)) {
    throw new Error("未知的VidHub影视分类：" + truncate(key, 40));
  }
  if (key === "home") {
    return { items: page === 1 ? homeItems() : [], hasMore: false, warning: "" };
  }
  const url = siteBaseUrl + "/vodshow/" + key + "--------" + page + "---.html";
  const html = getText(url);
  // Ported quirk: 电视剧 (2) hides 短剧 entries, 短剧 (29) keeps only them.
  const rows = parseItems(html, { noShort: key === "2", onlyShort: key === "29" });
  const items = dramasFromList(rows, categoryNameOf(key));
  return {
    items,
    hasMore: items.length > 0 && pageCount(html, page) > page,
    warning: "",
  };
}

function searchKeyword(keyword) {
  const text = String(keyword || "").trim().normalize("NFKC");
  if (text === "" || runeCount(text) > 80 || /\p{Cc}/u.test(text)) {
    throw new Error("请输入 1 至 80 个字符的搜索词");
  }
  return text;
}

function search(page, query) {
  page = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
  const keyword = searchKeyword(query);
  if (page > 1) {
    // The source search URL carries no page parameter; page 1 is all of it.
    return { items: [], hasMore: false, warning: "" };
  }
  const html = getText(siteBaseUrl + "/vodsearch/" + encodeURIComponent(keyword) + "-------------.html");
  return { items: dramasFromList(parseItems(html), "搜索"), hasMore: false, warning: "" };
}

function suggestions() {
  // No hot-words/suggestion endpoint in the source; avoid a search
  // request per keystroke.
  return [];
}

// ---------- detail / lines ----------

function sourceIdOf(raw) {
  let value = String(raw || "").trim();
  if (value.startsWith(mediaScheme)) {
    value = value.slice(mediaScheme.length);
  }
  const separator = value.lastIndexOf(":");
  if (separator >= 0 && !numericIdPattern.test(value)) {
    value = value.slice(separator + 1).trim();
  }
  const match = /(\d+)/.exec(value);
  value = match ? match[1] : "";
  if (!numericIdPattern.test(value)) {
    throw new Error("VidHub影视 ID 无效");
  }
  return value;
}

function labelValue(html, labels) {
  for (const label of labels) {
    const patterns = [
      new RegExp(label + "\\s*[：:]\\s*(?:</[^>]+>\\s*)?(?:<a[^>]*>\\s*)?([^<]{1,160})"),
      new RegExp(">" + label + "\\s*[：:]?\\s*</[^>]+>\\s*(?:<[^>]+>\\s*)?(?:<a[^>]*>\\s*)?([^<]{1,160})"),
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(html);
      if (match) {
        const value = cleanText(match[1]).replace(/[：:]\s*$/, "");
        if (value !== "" && value !== label) {
          return value;
        }
      }
    }
  }
  return "";
}

function detailBlocks(html) {
  // Ported: module-player-list tab blocks, regex first, then a
  // depth-counting scan for nested markup the regex cannot span.
  const blocks = [];
  const pattern = /<div class="module-list module-player-list tab-list sort-list"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    if (match[1].includes("/vodplay/")) {
      blocks.push(match[1]);
    }
  }
  if (blocks.length > 0) {
    return blocks;
  }
  const marker = '<div class="module-list module-player-list tab-list sort-list">';
  let pos = 0;
  while (true) {
    let start = html.indexOf(marker, pos);
    if (start === -1) {
      break;
    }
    start += marker.length;
    let depth = 0;
    let end = null;
    let i = start;
    while (i < html.length) {
      if (html.startsWith("<div ", i)) {
        depth += 1;
        i += 5;
      } else if (html.startsWith("</div>", i)) {
        if (depth === 0) {
          end = i + 6;
          break;
        }
        depth -= 1;
        i += 6;
      } else {
        i += 1;
      }
    }
    if (end !== null) {
      if (html.slice(start, end).includes("/vodplay/")) {
        blocks.push(html.slice(start, end));
      }
      pos = end;
    } else {
      pos = start + 1;
    }
  }
  return blocks;
}

function parseDetail(sourceId, html) {
  let name = "";
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html);
  if (h1) {
    name = cleanText(h1[1]);
  }
  if (name === "") {
    const title = /<title>([\s\S]*?)<\/title>/.exec(html);
    if (title) {
      name = cleanText(title[1]).split("-")[0].trim();
    }
  }
  let cover = "";
  const og = /<meta[^>]+property="og:image"[^>]+content="([^"]*)"/.exec(html) ||
    /<meta[^>]+content="([^"]*)"[^>]+property="og:image"/.exec(html);
  if (og && og[1]) {
    cover = fixUrl(og[1]);
  } else {
    const pic = /module-item-pic[\s\S]{0,400}?<img[^>]*(?:data-src|data-original|data-echo|data-lazy-src|src)=["']((?:https?:)?\/\/[^"']+)["']/i.exec(html) ||
      /<img[^>]*(?:data-src|data-original|data-echo|data-lazy-src)=["']((?:https?:)?\/\/[^"']+)["']/i.exec(html);
    if (pic) {
      cover = fixUrl(pic[1]);
    }
  }
  const descMatch = /<meta[^>]+name="description"[^>]+content="([^"]*)"/.exec(html) ||
    /<meta[^>]+content="([^"]*)"[^>]+name="description"/.exec(html);
  const intro = descMatch ? truncate(cleanText(descMatch[1]), 500) : "";
  let year = labelValue(html, ["年份", "年代"]);
  const yearMatch = /(\d{4})/.exec(year);
  if (!yearMatch && html.includes("年份")) {
    const near = /(\d{4})/.exec(html.slice(html.indexOf("年份"), html.indexOf("年份") + 200));
    year = near ? near[1] : "";
  } else {
    year = yearMatch ? yearMatch[1] : "";
  }
  const drama = dramaOf({
    vod_id: sourceId,
    vod_name: name || sourceId,
    vod_pic: cover,
    vod_year: year,
    vod_area: labelValue(html, ["地区", "国家"]),
    vod_class: labelValue(html, ["类型", "分类", "类别"]),
    vod_director: labelValue(html, ["导演"]),
    vod_actor: labelValue(html, ["主演", "演员"]),
    vod_content: intro,
    vod_remarks: labelValue(html, ["状态", "备注", "更新"]),
    vod_score: labelValue(html, ["评分", "豆瓣评分"]),
  }, "");
  if (drama === null) {
    throw new Error("VidHub影视未返回所请求的影视详情");
  }
  const cached = cacheRead("drama:" + sourceId);
  if (isRecord(cached)) {
    for (const key of ["cover", "coverUrl", "desc", "intro", "categoryName"]) {
      if (!drama[key] && cached[key]) {
        drama[key] = cached[key];
      }
    }
    if ((!drama.tags || drama.tags.length === 0) && Array.isArray(cached.tags)) {
      drama.tags = cached.tags;
    }
  }
  cacheWrite("drama:" + sourceId, drama, 30 * minuteMs);

  const lineNames = [];
  const namePattern = /data-dropdown-value="([^"]+)"/g;
  let nameMatch;
  while ((nameMatch = namePattern.exec(html)) !== null) {
    lineNames.push(cleanText(nameMatch[1]));
  }
  const blocks = detailBlocks(html);
  while (lineNames.length < blocks.length) {
    lineNames.push("线路" + (lineNames.length + 1));
  }
  const lines = [];
  blocks.slice(0, lineNames.length).forEach((block, index) => {
    const episodes = [];
    const seen = new Set();
    const epPattern = /href="\/vodplay\/(\d+)-(\d+)-(\d+)\.html"[^>]*>([\s\S]*?)<\/a>/g;
    let ep;
    while ((ep = epPattern.exec(block)) !== null) {
      const ref = ep[1] + "-" + ep[2] + "-" + ep[3];
      if (seen.has(ref)) {
        continue;
      }
      seen.add(ref);
      episodes.push({ ref, vodId: ep[1], sid: ep[2], nid: ep[3], title: cleanText(ep[4]) });
    }
    if (episodes.length > 0) {
      lines.push({ name: lineNames[index] || "线路" + (index + 1), episodes });
    }
  });
  return { drama, lines };
}

function fetchDetail(sourceId) {
  const cached = cacheRead("rawdetail:" + sourceId);
  if (isRecord(cached) && isRecord(cached.drama) && Array.isArray(cached.lines)) {
    return cached;
  }
  const html = getText(siteBaseUrl + "/voddetail/" + sourceId + ".html");
  if (html.trim() === "") {
    throw new Error("VidHub影视未返回所请求的影视详情");
  }
  const parsed = parseDetail(sourceId, html);
  cacheWrite("rawdetail:" + sourceId, parsed, 5 * minuteMs);
  return parsed;
}

function detail(rawSourceId) {
  const sourceId = sourceIdOf(rawSourceId);
  const cached = cacheRead("detail:" + sourceId);
  if (isRecord(cached) && isRecord(cached.drama) && Array.isArray(cached.chapters) && cached.chapters.length > 0) {
    return cached;
  }
  const parsed = fetchDetail(sourceId);
  const drama = parsed.drama;
  const line = parsed.lines[0];
  const chapters = line
    ? line.episodes.map((ep, index) => ({
        id: host.chapterId(sourceId, ep.sid + "-" + ep.nid),
        source: host.source,
        title: ep.title || "第" + (index + 1) + "集",
        videoUrl: mediaScheme + ep.ref,
        currentEpisode: index + 1,
      }))
    : [];
  let warning = "";
  if (chapters.length > 0) {
    drama.totalEpisode = chapters.length;
    drama.episodeCount = chapters.length;
    if (drama.remark === "" && chapters.length > 1) {
      drama.remark = "共" + chapters.length + "集";
      drama.badge = drama.remark;
    }
  } else {
    warning = "VidHub影视未返回播放列表";
  }
  const entry = { drama, chapters };
  if (warning !== "") {
    entry.warning = warning;
  }
  if (chapters.length > 0) {
    cacheWrite("detail:" + sourceId, entry, 5 * minuteMs);
  }
  return entry;
}

// ---------- media ----------

function episodeRefOf(task) {
  const chapter = isRecord(task) && isRecord(task.chapter) ? task.chapter : {};
  const videoUrl = String(chapter.videoUrl || "");
  let match = null;
  if (videoUrl.startsWith(mediaScheme)) {
    match = /^(\d+)-(\d+)-(\d+)$/.exec(videoUrl.slice(mediaScheme.length).trim());
  }
  if (!match) {
    for (const raw of [chapter.id, isRecord(task) ? task.chapterId : ""]) {
      const value = String(raw || "");
      const tail = value.slice(value.lastIndexOf(":") + 1).trim();
      // chapterId(sourceId, sid-nid): recover vod from the segment before.
      const parts = value.split(":");
      const vod = parts.length >= 2 ? parts[parts.length - 2] : "";
      const sidNid = /^(\d+)-(\d+)$/.exec(tail);
      if (sidNid && numericIdPattern.test(vod)) {
        match = [vod + "-" + tail, vod, sidNid[1], sidNid[2]];
        break;
      }
      const full = /(\d+)-(\d+)-(\d+)/.exec(value);
      if (full) {
        match = full;
        break;
      }
    }
  }
  if (!match) {
    throw new Error("VidHub影视章节无效，请刷新详情后重试");
  }
  return { ref: match[1] + "-" + match[2] + "-" + match[3], vodId: match[1], sid: match[2], nid: match[3] };
}

function mediaVariant(url, referer) {
  const qualityMatch = /(?:^|[^0-9])(2160|1440|1080|720|540|480|360)p?(?:[^0-9]|$)/i.exec(url);
  const media = {
    url,
    quality: qualityMatch ? parseInt(qualityMatch[1], 10) : 0,
    durationMs: 0,
    parse: 0,
    jx: 0,
    credentials: {
      userAgent,
      origin: siteBaseUrl,
      omitFetchMetadata: true,
    },
  };
  if (referer) {
    media.referer = referer;
    media.credentials.referer = referer;
  }
  return media;
}

function resolveEpisode(ref) {
  const playUrl = siteBaseUrl + "/vodplay/" + ref.ref + ".html";
  const html = getText(playUrl, { referer: siteBaseUrl + "/voddetail/" + ref.vodId + ".html" });
  if (html.trim() === "") {
    throw new Error("VidHub影视播放页为空");
  }
  const iframe = /<iframe[^>]*src="(\/player\/\?u=[^"]+)"/.exec(html) ||
    /src="(https?:\/\/[^"]*player[^"]*\?u=[^"]+)"/.exec(html) ||
    /<iframe[^>]*src="([^"]*[?&]u=[^"]+)"/.exec(html);
  if (!iframe) {
    throw new Error("VidHub影视未返回播放器地址，可能是该集已下架或接口变化");
  }
  let playerUrl = decodeEntities(iframe[1]);
  if (playerUrl.startsWith("/")) {
    playerUrl = siteBaseUrl + playerUrl;
  } else if (playerUrl.startsWith("//")) {
    playerUrl = "https:" + playerUrl;
  }
  const uMatch = /[?&]u=([^&]+)/.exec(playerUrl);
  if (!uMatch) {
    throw new Error("VidHub影视播放器地址无效");
  }
  // Pass u through verbatim, exactly as the Python source does.
  const text = getText(siteBaseUrl + "/player/api/resolve.php?u=" + uMatch[1], {
    referer: playerUrl,
    accept: "application/json, text/javascript, */*; q=0.01",
    xRequestedWith: true,
  });
  let result = null;
  try {
    result = JSON.parse(text);
  } catch (error) {
    result = null;
  }
  if (!isRecord(result) || Number(result.code) !== 200) {
    throw new Error("VidHub影视解析播放地址失败");
  }
  let url = firstNonEmpty(
    typeof result.url === "string" ? result.url : "",
    isRecord(result.data) && typeof result.data.url === "string" ? result.data.url : "",
    typeof result.data === "string" ? result.data : ""
  );
  url = fixUrl(url);
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("VidHub影视未返回可播放地址，可能是该集已下架或接口变化");
  }
  // Browser playback would send the player page as Referer; mirror that.
  return mediaVariant(url, playerUrl);
}

function resolveMedia(task) {
  const ref = episodeRefOf(task);
  const cacheKey = "media:" + ref.ref;
  const cached = cacheRead(cacheKey);
  if (isRecord(cached) && typeof cached.url === "string" && cached.url !== "") {
    return cached;
  }
  const primary = resolveEpisode(ref);
  const variants = [primary];
  // Same episode on other lines as fallback variants (cap 3 total),
  // using the line layout cached by detail().
  try {
    const parsed = cacheRead("rawdetail:" + ref.vodId);
    const lines = isRecord(parsed) && Array.isArray(parsed.lines) ? parsed.lines : [];
    let episodeIndex = -1;
    let primaryLine = -1;
    lines.forEach((line, lineIndex) => {
      const index = line.episodes.findIndex((ep) => ep.ref === ref.ref);
      if (index >= 0 && episodeIndex === -1) {
        episodeIndex = index;
        primaryLine = lineIndex;
      }
    });
    if (episodeIndex >= 0) {
      for (let lineIndex = 0; lineIndex < lines.length && variants.length < 3; lineIndex++) {
        if (lineIndex === primaryLine) {
          continue;
        }
        const ep = lines[lineIndex].episodes[episodeIndex];
        if (!ep) {
          continue;
        }
        try {
          const variant = resolveEpisode(ep);
          if (!variants.some((item) => item.url === variant.url)) {
            variants.push(variant);
          }
        } catch (error) {}
      }
    }
  } catch (error) {}
  const media = Object.assign({}, primary, { variants });
  cacheWrite(cacheKey, media, 5 * minuteMs);
  return media;
}

// ---------- recommendations / rankings ----------

function validRecommendation(genre, cursor) {
  if (genre !== "home_feed" && genre !== "find_drama" && !validCategory(genre)) {
    throw new Error("未知的VidHub影视推荐频道");
  }
  if (cursor !== null && cursor !== undefined) {
    if (!isRecord(cursor)) {
      throw new Error("VidHub影视推荐分页无效");
    }
    if (cursor.genre !== undefined && cursor.genre !== null && cursor.genre !== genre) {
      throw new Error("VidHub影视推荐分页与频道不符");
    }
    if (cursor.offset !== undefined && cursor.offset !== null &&
        (!Number.isInteger(cursor.offset) || cursor.offset < 0 || cursor.offset > 9999)) {
      throw new Error("VidHub影视推荐分页无效");
    }
    if (cursor.seen !== undefined && cursor.seen !== null &&
        (!Array.isArray(cursor.seen) || cursor.seen.some((id) => typeof id !== "string"))) {
      throw new Error("VidHub影视推荐分页无效");
    }
  }
  return null;
}

function recommendations(genre, cursor, seen) {
  validRecommendation(genre, cursor);
  const category = genre === "find_drama" ? "1" : (genre === "home_feed" || !genre ? "home" : genre);
  let offset = isRecord(cursor) && Number.isInteger(cursor.offset) ? cursor.offset : 0;
  const seenIds = new Set();
  const rawSeen = Array.isArray(seen)
    ? seen
    : (isRecord(cursor) && Array.isArray(cursor.seen) ? cursor.seen : []);
  for (const raw of rawSeen) {
    const value = String(raw);
    seenIds.add(value);
    const separator = value.lastIndexOf(":");
    if (separator >= 0) {
      seenIds.add(value.slice(separator + 1));
    }
  }
  let items = [];
  let hasMore = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const page = catalogPage(offset + 1, category);
    hasMore = page.hasMore;
    items = page.items.filter((item) => !seenIds.has(item.id) && !seenIds.has(item.sourceId));
    offset += 1;
    if (items.length > 0 || !hasMore) {
      break;
    }
  }
  return {
    items,
    cursor: { genre, offset, sessionId: "", cellId: "", showType: "", seen: null },
    hasMore,
  };
}

function rankingPage(boardId, page) {
  if (!rankingBoards[boardId]) {
    throw new Error("未知的VidHub影视榜单");
  }
  page = Math.min(Math.max(parseInt(page, 10) || 1, 1), 10000);
  const all = homeItems();
  const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
  const items = all.slice((page - 1) * pageSize, page * pageSize).map((drama, index) => ({
    rank: (page - 1) * pageSize + index + 1,
    drama,
    metric: drama.remark || drama.score || "",
  }));
  return { items, hasMore: page < totalPages, totalPages, updatedText: "" };
}

// ---------- cover / metadata / stubs for the rest of the interface ----------

function coverAddress(drama, id) {
  if (isRecord(drama) && firstNonEmpty(drama.cover, drama.coverUrl) !== "") {
    return fixUrl(firstNonEmpty(drama.cover, drama.coverUrl));
  }
  const sourceId = sourceIdOf(firstNonEmpty(id, isRecord(drama) ? drama.sourceId : ""));
  const cached = cacheRead("drama:" + sourceId);
  if (isRecord(cached) && firstNonEmpty(cached.cover, cached.coverUrl) !== "") {
    return firstNonEmpty(cached.cover, cached.coverUrl);
  }
  return fetchDetail(sourceId).drama.cover || "";
}

function needsExtraMetadata(drama) {
  return !isRecord(drama) ||
    firstNonEmpty(drama.cover, drama.coverUrl) === "" ||
    firstNonEmpty(drama.desc, drama.intro) === "";
}

function extraMetadata(drama, id) {
  const sourceId = sourceIdOf(firstNonEmpty(id, isRecord(drama) ? drama.sourceId : ""));
  const fresh = fetchDetail(sourceId).drama;
  return {
    id: isRecord(drama) && drama.id ? drama.id : fresh.id,
    cover: fresh.cover,
    coverUrl: fresh.coverUrl,
    desc: fresh.desc,
    intro: fresh.intro,
    tags: fresh.tags,
    score: fresh.score,
    views: fresh.views,
    heat: fresh.heat,
    onlineDate: fresh.onlineDate,
    year: fresh.year,
    area: fresh.area,
    actor: fresh.actor,
    director: fresh.director,
  };
}

function seasons() {
  return [];
}

function danmakuIds() {
  return null;
}

function danmaku() {
  throw new Error("VidHub影视不支持弹幕");
}

function devices() {
  return true;
}

function catalogState() {
  return { version: 1 };
}

function restoreCatalogState() {
  return null;
}

module.exports = {
  categories,
  validCategory,
  catalogPage,
  search,
  detail,
  resolveMedia,
  suggestions,
  validRecommendation,
  recommendations,
  danmakuIds,
  danmaku,
  devices,
  rankingPage,
  seasons,
  coverAddress,
  needsExtraMetadata,
  extraMetadata,
  catalogState,
  restoreCatalogState,
};
