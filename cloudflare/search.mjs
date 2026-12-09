const deadline = () => AbortSignal.timeout(8500);
async function mercari(keyword) {
  const query=new URLSearchParams({keyword,status:'on_sale'});
  const r=await fetch('https://jp.mercari.com/search?'+query,{signal:deadline()});
  if(!r.ok) throw Error('Mercari unavailable');
  const html=await r.text(),items=[];
  const cells=html.split(/<li\b[^>]*\bdata-testid="item-cell"[^>]*>/i).slice(1);
  for(const part of cells) {
    const cell=part.split('</li>',1)[0];
    const id=cell.match(/href="(?:https:\/\/jp\.mercari\.com)?\/item\/(m\d+)"/)?.[1];
    const raw=cell.match(/data-testid="thumbnail-item-name"[^>]*>([^<]+)/)?.[1] || cell.match(/alt="([^"]+)"/)?.[1]?.replace(/のサムネイル$/,'');
    if(!id||!raw) continue;
    const price=cell.match(/(?:¥|￥)(?:\s|<[^>]+>)*([\d,]+)/)?.[1]?.replaceAll(',','');
    const title=raw.replaceAll('&quot;','"').replaceAll('&#x27;',"'").replaceAll('&amp;','&');
    items.push({title,price,image:'https://static.mercdn.net/item/detail/orig/photos/'+id+'_1.jpg',url:'https://jp.mercari.com/item/'+id});
    if(items.length===30) break;
  }
  if(!items.length&&!/該当する商品がありません|検索結果はありません|検索条件に一致する商品が見つかりません|検索条件に一致する商品はありません/.test(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''))) throw Error('Unrecognized search results');
  return {items};

}
function mandarakeItems(rows) {
  return rows.filter(i=>/^\d+$/.test(i.idx??i.item_code)&&i.title&&Number(i.adult||0)===0).slice(0,30).map(i=>({
    title:i.title,price:i.price,image:new URL(i.thumbnail||i.thumnail||'','https://img.mandarake.co.jp/').href,
    url:'https://order.mandarake.co.jp/order/detailPage/item?itemCode='+(i.idx??i.item_code)
  }));
}
async function auctionSearch(keyword) {
  const endpoint='https://ekizo.mandarake.co.jp/auction/item/itemsListJa.html';
  const r=await fetch(endpoint+'?'+new URLSearchParams({keywords:1,t:0,q:keyword}),{signal:deadline()});
  if(!r.ok) throw Error();
  const items=[], words=keyword.normalize('NFKC').toLowerCase().split(/\s+/);
  let row;
  const parser=new HTMLRewriter().on('.block',{element(e){
    const item={auction:true,title:'',price:'',image:'',url:''};
    row=item;
    e.onEndTag(()=>{if(item.url&&words.every(w=>item.title.normalize('NFKC').toLowerCase().includes(w))&&items.length<20) items.push(item);});
  }}).on('.block .title a',{element(e){
    const href=e.getAttribute('href')||'';
    if(row&&/^itemInfoJa\.html\?index=\d+$/.test(href)) row.url=new URL(href,endpoint).href;
  }}).on('.block #itemName',{text(t){if(row) row.title+=t.text;}})
    .on('.block #nowPrice',{text(t){if(row) row.price+=t.text.replace(/\D/g,'');}})
    .on('.block .thum img',{element(e){if(row) row.image=e.getAttribute('src')||'';}});
  await parser.transform(r).text();
  return items;
}

async function mandarake(keyword) {
  const params=new URLSearchParams({callback:'json_callback',limit:30,offset:0,keyword,lang:'ja',category:'00',urikire_ari:0,adult_condition:0});
  try {
    const r=await fetch('https://order.mandarake.co.jp/order/json/itemlist?'+params,{signal:deadline(),headers:{Referer:'https://www.mandarake.co.jp/'}});
    if(!r.ok) throw Error();
    const json=(await r.text()).trim().replace(/^json_callback\s*\(/,'').replace(/\)\s*;?\s*$/,'');
    const data=JSON.parse(json);
    if(Array.isArray(data.items)) return {items:mandarakeItems(data.items)};
  } catch {}
  const r=await fetch('https://tools.mandarake.co.jp/tools/newArrivalItems/',{method:'POST',signal:deadline(),headers:{'Content-Type':'application/json',Origin:'https://www.mandarake.co.jp',Referer:'https://www.mandarake.co.jp/'},body:JSON.stringify({count:100,adult:false,stock_only:true})});
  if(!r.ok) throw Error();
  const data=await r.json();
  if(!Array.isArray(data.data)) throw Error();
  const normalize=s=>s.normalize('NFKC').toLowerCase();
  const words=normalize(keyword).split(/\s+/);
  return {recentOnly:true,items:mandarakeItems(data.data.filter(i=>words.every(w=>normalize(i.title||'').includes(w))))};
}
async function queuedSearch(db,q,headers) {
  const row=await db.prepare("SELECT result FROM product_search_queue WHERE q=? AND requested>=unixepoch()-600").bind(q).first();
  if(row?.result) return Response.json({items:JSON.parse(row.result)},{headers});
  if(!row) {
    await db.batch([
      db.prepare("DELETE FROM product_search_queue WHERE requested<unixepoch()-600"),
      db.prepare("INSERT OR IGNORE INTO product_search_queue(q,requested) SELECT ?,unixepoch() WHERE (SELECT COUNT(*) FROM product_search_queue)<100").bind(q)
    ]);
  }
  return Response.json({pending:true},{status:202,headers});
}
export async function productSearch(req,ctx,headers,db) {
  const params=new URL(req.url).searchParams;
  const q=(params.get('q')||'').trim(),shop=params.get('shop');
  if(req.method!=='GET'||!q||q.length>80||!['mercari','mandarake'].includes(shop)) return Response.json({},{status:400,headers});
  if(shop==='mercari'&&params.get('pending')==='1') return queuedSearch(db,q,headers);
  const cacheKey=new URL('/product-search',req.url);
  cacheKey.search=new URLSearchParams({shop,q});
  const cached=await caches.default.match(cacheKey.href);
  if(cached) return cached;
  try {
    let data;
    if(shop==='mercari') data=await mercari(q);
    else {
      const [catalogue,auctions]=await Promise.allSettled([mandarake(q),auctionSearch(q)]);
      if(catalogue.status==='rejected'&&auctions.status==='rejected') throw Error();
      data=catalogue.status==='fulfilled'?catalogue.value:{items:[],catalogueUnavailable:true};
      if(auctions.status==='fulfilled') data.items.push(...auctions.value);
    }
    const result=Response.json(data,{headers:{...headers,'Cache-Control':'public, max-age=60'}});
    ctx.waitUntil(caches.default.put(cacheKey.href,result.clone()));
    return result;
  } catch {if(shop==='mercari') return queuedSearch(db,q,headers); return Response.json({},{status:503,headers});}
}
