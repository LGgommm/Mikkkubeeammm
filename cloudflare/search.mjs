const deadline = (ms=6000) => AbortSignal.timeout(ms);
const fleaMarketOrigin='https://paypayfleamarket.yahoo.co.jp';

export function fleaMarketProduct(url) {
  if(url.origin!==fleaMarketOrigin || url.username || url.password) return '';
  return url.pathname.match(/^\/item\/(z\d{5,20})\/?$/)?.[1] || '';
}

async function fleaMarket(keyword) {
  // Read the storefront's public search page without requesting account or auction data.
  if(/^\.{1,2}$/.test(keyword)) return {items:[]};
  const page=fleaMarketOrigin+'/search/'+encodeURIComponent(keyword);
  const response=await fetch(page,{signal:deadline(),headers:{Accept:'text/html'}});
  if(!response.ok && response.status!==404) throw Error('Yahoo Flea Market HTTP '+response.status);
  if(response.url && !response.url.startsWith(fleaMarketOrigin+'/search/')) throw Error('Unexpected Yahoo Flea Market search URL');
  const html=await response.text();
  const state=html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
  if(!state) throw Error('Missing Yahoo Flea Market search data');
  const payload=JSON.parse(state);
  const result=payload.props?.initialState?.searchState?.search?.result;
  if(payload.page!=='/search/[query]' || typeof payload.query?.query!=='string' || normalize(payload.query.query).trim()!==normalize(keyword) || !Array.isArray(result?.items))
    throw Error('Unexpected Yahoo Flea Market search response');
  // A verified search page with HTTP 404 contains related suggestions, not exact results.
  if(response.status===404) return {items:[]};
  const items=[], seen=new Set();
  for(const row of result.items) {
    if(row?.itemStatus!=='OPEN' || typeof row.id!=='string' || !/^z\d{5,20}$/.test(row.id) || seen.has(row.id)) continue;
    if(typeof row.title!=='string' || !row.title.trim() || !Number.isSafeInteger(row.price) || row.price<=0) continue;
    let image='';
    if(typeof row.thumbnailImageUrl==='string') {
      try {
        const url=new URL(row.thumbnailImageUrl);
        if(url.protocol==='https:' && url.hostname.endsWith('.yimg.jp') && !url.username && !url.password && !url.port) image=url.href;
      } catch {}
    }
    seen.add(row.id);
    items.push({title:row.title.trim(),price:row.price,image,url:fleaMarketOrigin+'/item/'+row.id,
      posted_at:typeof row.openTime==='string' ? registeredAt(Date.parse(row.openTime)/1000) : undefined});
    if(items.length===30) break;
  }
  return {items};
}

function registeredAt(value) {
  const seconds=Number(value);
  return Number.isSafeInteger(seconds) && seconds>=946684800 && seconds<=Date.now()/1000+3600 ? seconds : undefined;
}
async function mercari(keyword) {
  const query=new URLSearchParams({keyword,status:'on_sale'});
  const r=await fetch('https://jp.mercari.com/search?'+query,{signal:deadline()});
  if(!r.ok) throw Error('Mercari unavailable');
  const html=await r.text(),items=[];
  // The public search tiles omit timestamps, but the server-rendered payload includes creation time.
  const posted=new Map();
  for(const script of html.matchAll(/self\.__next_f\.push\((\[[^\r\n]*?\])\)<\/script>/g)) {
    let payload;
    try {payload=JSON.parse(script[1])[1];} catch {continue;}
    if(typeof payload!=='string' || !payload.includes('"created"')) continue;
    for(const [,id,seconds] of payload.matchAll(/"id":"(m\d+)"[^{}]{0,1400}?"created":\s*"?(\d{10})(?!\d)/g)) {
      const timestamp=registeredAt(seconds);
      if(timestamp) posted.set(id,timestamp);
    }
  }
  const cells=html.split(/<li\b[^>]*\bdata-testid="item-cell"[^>]*>/i).slice(1);
  for(const part of cells) {
    const cell=part.split('</li>',1)[0];
    const id=cell.match(/href="(?:https:\/\/jp\.mercari\.com)?\/item\/(m\d+)"/)?.[1];
    const raw=cell.match(/data-testid="thumbnail-item-name"[^>]*>([^<]+)/)?.[1] || cell.match(/alt="([^"]+)"/)?.[1]?.replace(/のサムネイル$/,'');
    if(!id||!raw) continue;
    const price=cell.match(/(?:¥|￥)(?:\s|<[^>]+>)*([\d,]+)/)?.[1]?.replaceAll(',','');
    const title=raw.replaceAll('&quot;','"').replaceAll('&#x27;',"'").replaceAll('&amp;','&');
    items.push({title,price,posted_at:posted.get(id),image:'https://static.mercdn.net/thumb/item/webp/'+id+'_1.jpg',url:'https://jp.mercari.com/item/'+id});
    if(items.length===30) break;
  }
  if(!items.length&&!/該当する商品がありません|検索結果はありません|検索条件に一致する商品が見つかりません|検索条件に一致する商品はありません/.test(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''))) throw Error('Unrecognized search results');
  return {items};

}

const surugayaOrigin='https://www.suruga-ya.jp';
function surugayaId(href) {
  try {
    const url=new URL(href,surugayaOrigin);
    if(url.origin!==surugayaOrigin) return '';
    return url.pathname.match(/^\/product\/detail\/([\da-z]{6,20})$/i)?.[1] || '';
  } catch {return '';}
}
async function surugaya(keyword) {
  const query=new URLSearchParams({category:'',search_word:keyword,adult_s:'2'});
  const response=await fetch(surugayaOrigin+'/search?'+query,{signal:deadline(3500),headers:{'Accept-Language':'ja'}});
  if(!response.ok) throw Error('Surugaya HTTP '+response.status);
  const items=[], seen=new Set();
  let row=null, hit='';
  const parser=new HTMLRewriter()
    .on('#search_header .hit',{text(chunk){hit+=chunk.text;}})
    .on('.item',{element(element){
      const item={id:'',title:'',prices:[]};
      row=item;
      element.onEndTag(()=>{
        if(row===item) row=null;
        const title=item.title.replace(/\s+/g,' ').trim();
        if(!item.id || !title || !item.prices.length || seen.has(item.id) || items.length>=30) return;
        seen.add(item.id);
        items.push({title,price:Math.min(...item.prices),url:surugayaOrigin+'/product/detail/'+item.id,
          image:surugayaOrigin+'/database/photo.php?size=m&shinaban='+item.id});
      });
    }})
    .on('.item .title a',{element(element){if(row) row.id=surugayaId(element.getAttribute('href')||'');}})
    .on('.item .product-name',{text(chunk){if(row) row.title+=chunk.text;}})
    .on('.item .item_price .price_teika strong',{element(element){
      const item=row;
      if(!item) return;
      element.onEndTag(()=>{
        const match=item.amount?.match(/[￥¥]\s*([\d,]+)/);
        if(match) item.prices.push(Number(match[1].replaceAll(',','')));
        item.amount='';
      });
    },text(chunk){if(row) row.amount=(row.amount||'')+chunk.text;}});
  await parser.transform(response).arrayBuffer();
  if(!items.length && !/該当件数\s*[:：]\s*0件/.test(hit)) throw Error('Unrecognized Surugaya results');
  return {items};
}

const yahooSurugayaStore='https://store.shopping.yahoo.co.jp/suruga-ya/';
export function yahooSurugayaProduct(url) {
  if(url.origin!=='https://store.shopping.yahoo.co.jp' || url.username || url.password) return '';
  return url.pathname.match(/^\/suruga-ya\/([a-z0-9_-]{6,40})\.html$/i)?.[1] || '';
}
async function surugayaYahoo(keyword) {
  const page=yahooSurugayaStore+'search.html?'+new URLSearchParams({p:keyword});
  const response=await fetch(page,{signal:deadline(8000),headers:{Accept:'text/html'}});
  if(!response.ok) throw Error('Surugaya Yahoo HTTP '+response.status);
  if(response.url && !response.url.startsWith(yahooSurugayaStore+'search.html')) throw Error('Surugaya Yahoo redirected away from store search');
  const html=await response.text();
  const state=html.match(/<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)?.[1];
  if(!state) throw Error('Surugaya Yahoo search data missing');
  const data=JSON.parse(state);
  const store=data.props?.initialState?.bff;
  if(store?.storeResultHeader?.url!==yahooSurugayaStore || data.query?.storeid!=='suruga-ya' || typeof data.query?.p!=='string' || normalize(data.query.p).trim()!==normalize(keyword))
    throw Error('Unexpected Surugaya Yahoo search');
  const blocks=Object.values(store.searchResults?.items||{}).flat();
  const rows=blocks.flatMap(block=>block?.type==='RESULT'&&Array.isArray(block.content?.items)?block.content.items:[]);
  const seen=new Set(), items=[];
  for(const row of rows) {
    if(row?.storeId!=='suruga-ya' || typeof row.name!=='string' || !row.name.trim() || !Number.isSafeInteger(row.price) || row.price<=0) continue;
    const stock=row.quickView?.stock;
    if(/在庫なし|売り切れ|品切れ/.test(stock?.noTypeText||'')) continue;
    try {
      const product=yahooSurugayaProduct(new URL(row.url));
      if(!product || seen.has(product)) continue;
      seen.add(product);
      const image=row.image?.imageUrl;
      items.push({title:row.name.trim(),url:yahooSurugayaStore+product+'.html',price:row.price,channel:'yahoo',
        image:typeof image==='string' && /^https:\/\/(?:item-)?shopping\.c\.yimg\.jp\//.test(image)?image:''});
      if(items.length===30) break;
    } catch {}
  }
  if(!items.length && store.searchResultHeader?.hitCount!==0 && !rows.length)
    throw Error('Unrecognized Surugaya Yahoo results');
  return {items,storeChannel:'yahoo'};
}
async function searchSurugaya(keyword) {
  try {return await surugaya(keyword);}
  catch (mainError) {
    try {return await surugayaYahoo(keyword);}
    catch (backupError) {
      const code=error=>error.name==='TimeoutError'?'timeout':error.message.match(/\bHTTP (\d{3})\b/)?.[1] || (/redirect/i.test(error.message)?'redirected':'unreadable');
      const error=Error('Both Surugaya storefronts are unavailable');
      error.sources={main:code(mainError),yahoo:code(backupError)};
      throw error;
    }
  }
}
function mandarakeItems(rows) {
  return rows.filter(i=>/^\d+$/.test(i.idx??i.item_code)&&typeof i.title==='string'&&i.title.trim()&&Number(i.adult||0)===0).map(i=>{
    const thumbnail=i.thumbnail || i.thumnail || '';
    let image='';
    try {
      const url=new URL(thumbnail,'https://img.mandarake.co.jp/');
      if(thumbnail && url.origin==='https://img.mandarake.co.jp') image=url.href;
    } catch {}
    return {title:i.title,price:i.price,image,branch:String(i.shop??i.shop_code??''),
      url:'https://order.mandarake.co.jp/order/detailPage/item?itemCode='+(i.idx??i.item_code)};
  });
}
const normalize = value=>value.normalize('NFKC').toLowerCase().replace(/[\u3041-\u3096]/g,c=>String.fromCharCode(c.charCodeAt(0)+0x60));
const compact=value=>normalize(value).replace(/[\s\p{P}\p{S}]+/gu,'');
const mandarakeAliases=[{
  terms:['まどマギ','まどかマギカ','魔法少女まどかマギカ','Madoka Magica','Puella Magi Madoka Magica','마도카 마기카','마법소녀 마도카 마기카','마마마'].map(compact),
  productTitles:['鹿目まどか','暁美ほむら','巴マミ','美樹さやか','佐倉杏子','アルティメットまどか','悪魔ほむら','キュゥべえ'].map(compact),
  catalogue:'魔法少女まどか'
}];
function mandarakeQuery(keyword) {
  const tokens=keyword.split(/\s+/);
  for(const group of mandarakeAliases) {
    for(let start=0;start<tokens.length;start++) {
      for(let end=Math.min(start+5,tokens.length);end>start;end--) {
        if(!group.terms.includes(compact(tokens.slice(start,end).join(' ')))) continue;
        const other=tokens.slice(0,start).concat(tokens.slice(end));
        const qualifiers=other.map(compact).filter(Boolean);
        const alternatives=group.terms.concat(group.productTitles);
        return {expanded:true,catalogue:[group.catalogue,...other].join(' '),matches:title=>{
          const key=compact(title);
          return alternatives.some(word=>key.includes(word)) && qualifiers.every(word=>key.includes(word));
        }};
      }
    }
  }
  return {expanded:false,catalogue:keyword,matches:titleMatcher(keyword)};
}
function titleMatcher(keyword) {
  const query=normalize(keyword).trim();
  const words=query.split(/\s+/).map(compact).filter(Boolean);
  if(!words.length) return title=>normalize(title).includes(query);
  return title=>{const key=compact(title);return words.every(word=>key.includes(word));};
}
// Branch IDs are the published shop IDs in Mandarake's store feeds. A single
// chain-wide window can be dominated by a few branches adding many items.
const mandarakeBranches=[1,4,6,7,11,23,26,27,28,29,30,32,33,34,35,36,55];
async function mandarakeArrivals(shop) {
  const response=await fetch('https://tools.mandarake.co.jp/tools/newArrivalItems/',{
    method:'POST',signal:deadline(4200),headers:{'Content-Type':'application/json',Origin:'https://www.mandarake.co.jp',Referer:'https://www.mandarake.co.jp/'},
    body:JSON.stringify({shop,count:100,adult:false,stock_only:true})
  });
  if(!response.ok) throw Error('Mandarake arrivals HTTP '+response.status);
  const data=await response.json();
  if(!Array.isArray(data.data) || data.status && data.status!=='success') throw Error('Invalid Mandarake arrivals');
  return mandarakeItems(data.data.slice(0,100));
}
async function recentMandarake(requestUrl,ctx) {
  const key=new URL('/recent-mandarake-by-branch-v1',requestUrl).href;
  const cached=await caches.default.match(key);
  if(cached) return cached.json();

  const rows=new Map();
  let checked=0;
  // Fan out in four small groups and share the snapshot across keywords.
  const groups=Array.from({length:5},(_,offset)=>mandarakeBranches.filter((_,index)=>index%5===offset));
  await Promise.all(groups.map(async group=>{
    for(const shop of group) {
      try {
        for(const item of await mandarakeArrivals(shop)) rows.set(item.url,item);
        checked++;
      } catch {}
    }
  }));
  if(!checked) {
    for(const item of await mandarakeArrivals(undefined)) rows.set(item.url,item);
  }
  const data={items:[...rows.values()],checked};
  const ttl=checked>=12?150:35;
  ctx.waitUntil(caches.default.put(key,Response.json(data,{headers:{'Cache-Control':'public, max-age='+ttl}})));
  return data;
}

const mandarakePageSize=48;
async function mandarakeGuestCookie() {
  // Open the public Japanese landing page, just like an ordinary guest visit.
  let status='guest-unavailable';
  for(const path of ['/index2.html','/']) {
    try {
      const response=await fetch('https://www.mandarake.co.jp'+path,{signal:deadline(6000),redirect:'manual'});
      const headers=[...(response.headers.getAll?.('Set-Cookie')||[]),...(response.headers.getSetCookie?.()||[]),response.headers.get('Set-Cookie')||''];
      const cookie=response.ok && headers.map(line=>line.match(/(?:^|[,;]\s*)(tr_mndrk_user=[A-Za-z0-9._%~-]{5,180})(?=;|,|$)/i)?.[1]).find(Boolean);
      try {await response.body?.cancel();} catch {}
      if(cookie) return cookie;
      status=response.ok?'guest-cookie-missing':'guest-http-'+response.status;
    } catch(error) {status=error.name==='TimeoutError'?'guest-timeout':'guest-request-error';}
  }
  throw Error(status);
}
async function mandarakeCatalogue(query,page) {
  const cookie=await mandarakeGuestCookie();
  const offset=(page-1)*mandarakePageSize;
  const params=new URLSearchParams({callback:'json_callback',limit:mandarakePageSize,offset,keyword:query.catalogue,lang:'ja',category:'00',urikire_ari:0,adult_condition:0});
  const r=await fetch('https://order.mandarake.co.jp/order/json/itemlist?'+params,{signal:deadline(8000),redirect:'manual',headers:{Cookie:cookie,Referer:'https://order.mandarake.co.jp/order/'}});
  if(!r.ok) throw Error('catalogue-http-'+r.status);
  const body=(await r.text()).trim();
  const wrapped=body.match(/^json_callback\s*\(([\s\S]*)\)\s*;?$/);
  let data;
  try {data=JSON.parse(wrapped?wrapped[1]:body);} catch {throw Error('catalogue-data-invalid');}
  const total=Number(data.total);
  if(!Array.isArray(data.items) || !Number.isSafeInteger(total) || total<0) throw Error('catalogue-data-invalid');
  const available=data.items.filter(i=>i?.adult!=null && Number(i.adult)===0 && (i.zaiko===true || (typeof i.zaiko==='number'||typeof i.zaiko==='string') && Number(i.zaiko)>0));
  const unique=new Map();
  for(const item of mandarakeItems(available)) if(!query.expanded||query.matches(item.title)) unique.set(item.url,item);
  const nextPage=data.items.length>=mandarakePageSize && offset+mandarakePageSize<total && page<1000?page+1:null;
  return {items:[...unique.values()],scope:'catalogue',page,nextPage};
}
async function mandarake(query,page,requestUrl,ctx) {
  let catalogueStatus;
  try {
    return await mandarakeCatalogue(query,page);
  } catch(error) {
    catalogueStatus=/^(guest|catalogue)-[a-z0-9-]{3,32}$/.test(error.message)?error.message:error.name==='TimeoutError'?'catalogue-timeout':'catalogue-unavailable';
    if(page>1) return {items:[],catalogueUnavailable:true,catalogueStatus};
  }
  const {items,checked}=await recentMandarake(requestUrl,ctx);
  return {recentOnly:true,catalogueStatus,branchesChecked:checked,totalBranches:mandarakeBranches.length,items:items.filter(i=>query.matches(i.title)).slice(0,30)};
}
async function queuedSearch(db,q,shop,headers) {
  const table=shop==='surugaya'?'surugaya_search_queue':'product_search_queue';
  const row=await db.prepare(`SELECT result FROM ${table} WHERE q=? AND requested>=unixepoch()-600`).bind(q).first();
  if(row?.result) {
    const saved=JSON.parse(row.result);
    if(Array.isArray(saved)) return Response.json({items:saved},{headers});
    if(saved?.storeChannel==='yahoo' && Array.isArray(saved.items)) return Response.json(saved,{headers});
    if(saved.unavailable && saved.until>Date.now()/1000) return Response.json({sourceUnavailable:true},{status:503,headers});
    await db.prepare(`DELETE FROM ${table} WHERE q=? AND result=?`).bind(q,row.result).run();
    return queuedSearch(db,q,shop,headers);
  }
  if(!row) {
    await db.batch([
      db.prepare(`DELETE FROM ${table} WHERE requested<unixepoch()-600`),
      db.prepare(`INSERT OR IGNORE INTO ${table}(q,requested) SELECT ?,unixepoch() WHERE (SELECT COUNT(*) FROM ${table})<100`).bind(q)
    ]);
  }
  return Response.json({pending:true},{status:202,headers});
}
export async function productSearch(req,ctx,headers,db) {
  const params=new URL(req.url).searchParams;
  const q=(params.get('q')||'').trim(),shop=params.get('shop');
  if(req.method!=='GET'||!q||q.length>80||!['mercari','mandarake','surugaya','jdirect'].includes(shop)) return Response.json({},{status:400,headers});
  const page=shop==='mandarake'?Number(params.get('page')??1):1;
  if(!Number.isInteger(page)||page<1||page>1000) return Response.json({},{status:400,headers});
  const cacheKey=new URL(shop==='mandarake'?'/mandarake-catalogue-v2':'/product-search-cache-v5',req.url);
  cacheKey.search=new URLSearchParams({shop,q});
  if(shop==='mandarake') cacheKey.searchParams.set('page',page);
  const cached=await caches.default.match(cacheKey.href);
  if(cached) return cached;
  function cache(data) {
    const seconds=data.recentOnly || data.catalogueUnavailable ? 30 : 90;
    const result=Response.json(data,{headers:{...headers,'Cache-Control':'public, max-age='+seconds}});
    ctx.waitUntil(caches.default.put(cacheKey.href,result.clone()));
    return result;
  }
  async function fallback() {
    const result=await queuedSearch(db,q,shop,headers);
    return result.status===200 ? cache(await result.json()) : result;
  }
  if((shop==='mercari'||shop==='surugaya')&&params.get('pending')==='1') return fallback();
  try {
    let data;
    if(shop==='mercari') data=await mercari(q);
    else if(shop==='surugaya') data=await searchSurugaya(q);
    else if(shop==='jdirect') data=await fleaMarket(q);
    else {
      data=await mandarake(mandarakeQuery(q),page,req.url,ctx);
    }
    if(shop==='mandarake' && page>1 && data.catalogueUnavailable) return Response.json(data,{status:503,headers});
    return cache(data);
  } catch(error) {
    if(shop==='surugaya') {
      console.warn('Surugaya search queued:',error.sources);
      const queued=await fallback();
      if(queued.status===202 && error.sources) return Response.json({pending:true,sources:error.sources},{status:202,headers});
      return queued;
    }
    if(shop==='mercari') return fallback();
    return Response.json({},{status:503,headers});
  }
}
