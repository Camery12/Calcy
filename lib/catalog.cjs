// Spiele-Listen, Suche und Titelbilder aus dem Steam-Shop. Es gehen nur Suchwörter und Steam-Nummern raus.
const API = 'https://api.steampowered.com/', IMG = 'https://shared.akamai.steamstatic.com/store_item_assets/', ctx = { language: 'german', country_code: 'DE' };
const want = { include_assets: true, include_basic_info: true, include_reviews: true, include_screenshots: true, include_tag_count: 6, include_release: true };
const PAGE = 40;
const grab = async (u, timeout = 12000) => { const r = await fetch(u, { signal: AbortSignal.timeout(timeout) }); if (!r.ok) throw new Error('Der Steam-Shop antwortet gerade nicht.'); return r; };
const ask = async (p, q) => (await (await grab(`${API}${p}/v1/?input_json=${encodeURIComponent(JSON.stringify(q))}`)).json()).response || {};
class Catalog {
  constructor() { this.items = new Map(); this.lists = new Map(); this.tagNames = null; }
  async tags() { return (this.tagNames ||= (await (await grab('https://store.steampowered.com/tagdata/populartags/german')).json()).map((t) => ({ id: t.tagid, name: t.name }))); }
  keep(x) {
    // Reine Erwachsenenspiele bleiben draußen.
    if (!x?.appid || !x.name || x.success !== 1 || x.type !== 0 || (x.content_descriptorids || []).some((d) => d === 3 || d === 4)) return null;
    const a = x.assets || {}, url = (f) => (f && a.asset_url_format ? a.asset_url_format.replace('${FILENAME}', f) : null), r = x.reviews?.summary_filtered;
    const v = { id: `steam-${x.appid}`, appId: String(x.appid), name: x.name, text: x.basic_info?.short_description || '', dev: x.basic_info?.developers?.[0]?.name || '', year: x.release?.steam_release_date ? new Date(x.release.steam_release_date * 1000).getFullYear() : null, percent: r?.review_count ? r.percent_positive : null, reviews: r?.review_count || 0, tagIds: x.tagids || [] };
    v.img = { tall: url(a.library_capsule), wide: url(a.header), shots: (x.screenshots?.all_ages_screenshots || []).slice(0, 6).map((s) => s.filename) };
    this.items.set(v.appId, v); return v;
  }
  view(v) { const names = new Map((this.tagNames || []).map((t) => [t.id, t.name])); const { img, tagIds, ...x } = v; return { ...x, tall: !!img.tall, wide: !!img.wide, shots: img.shots.length, tags: tagIds.map((id) => ({ id, name: names.get(id) })).filter((t) => t.name).slice(0, 5) }; }
  async byIds(ids) { const miss = ids.filter((i) => !this.items.has(String(i))); for (let i = 0; i < miss.length; i += 50) for (const x of (await ask('IStoreBrowseService/GetItems', { ids: miss.slice(i, i + 50).map((appid) => ({ appid: Number(appid) })), context: ctx, data_request: want })).store_items || []) this.keep(x); return ids.map((i) => this.items.get(String(i))).filter(Boolean); }
  async list(kind, { page = 0, q = '', tag } = {}) {
    const key = `${kind}|${page}|${q}|${tag || ''}`, old = this.lists.get(key); if (old && Date.now() - old.at < 36e5) return old.v;
    await this.tags().catch(() => {});
    let ids, more = false; const cut = (l) => { more = l.length > (page + 1) * PAGE; return l.slice(page * PAGE, (page + 1) * PAGE); };
    if (kind === 'played') ids = cut(((await ask('ISteamChartsService/GetMostPlayedGames', {})).ranks || []).map((x) => x.appid));
    else if (kind === 'sold') { ids = ((await ask('IStoreTopSellersService/GetWeeklyTopSellers', { country_code: 'DE', context: ctx, page_start: page * PAGE, page_count: PAGE })).ranks || []).map((x) => x.appid); more = ids.length === PAGE && page < 2; }
    else if (kind === 'new') { const f = await (await grab('https://store.steampowered.com/api/featuredcategories/?cc=DE&l=german')).json(); ids = [...new Set([...(f.new_releases?.items || []), ...(f.coming_soon?.items || [])].map((x) => x.id))]; }
    else if (kind === 'search') ids = ((await (await grab(`https://store.steampowered.com/api/storesearch/?cc=DE&l=german&term=${encodeURIComponent(q.slice(0, 80))}`)).json()).items || []).map((x) => x.id);
    else { const r = await ask('IStoreQueryService/Query', { query: { start: page * PAGE, count: PAGE, sort: 12, filters: { type_filters: { include_games: true }, tagids_must_match: [{ tagids: [String(Number(kind === 'multi' ? 3859 : tag))] }] } }, context: ctx, data_request: want }); ids = (r.store_items || []).map((x) => (this.keep(x), x.appid)); more = ids.length === PAGE; }
    const v = { items: (await this.byIds(ids)).map((x) => this.view(x)), more }; this.lists.set(key, { at: Date.now(), v }); return v;
  }
  async item(appId) { await this.tags().catch(() => {}); const [v] = await this.byIds([appId]); return v ? this.view(v) : null; }
  url(appId, what) { const i = this.items.get(appId)?.img, p = i && (/^\d$/.test(what) ? i.shots[+what] : ['tall', 'wide'].includes(what) ? i[what] : null); return p && /^[\w./?=-]+$/.test(p) && !p.includes('..') ? IMG + p : null; }
}
// Titelbild von Spielen, die es nicht bei Steam gibt.
const MS = { 'minecraft-java': '9NBLGGH2JHXJ', 'xbox-minecraft-for-windows': '9NBLGGH2JHXJ', 'xbox-minecraft-launcher': '9NBLGGH2JHXJ', roblox: '9NBLGGGZM6WM' };
async function msPoster(id) {
  if (!MS[id]) return null; const p = (await (await grab(`https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${MS[id]}&market=DE&languages=de-de&MS-CV=x.1`)).json()).Products?.[0];
  const u = p?.LocalizedProperties?.[0]?.Images?.find((i) => i.ImagePurpose === 'Poster')?.Uri; if (!u || !/^\/\/store-images\.s-microsoft\.com\/image\//.test(u)) return null;
  return Buffer.from(await (await grab(`https:${u}?q=90&w=600&h=900`)).arrayBuffer());
}
module.exports = { Catalog, msPoster };
