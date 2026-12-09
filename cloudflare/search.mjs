const deadline = () => AbortSignal.timeout(8500);
const packed = value => btoa(String.fromCharCode(...value)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const segment = value => packed(new TextEncoder().encode(JSON.stringify(value)));
async function mercari(keyword) {
  const url='https://api.mercari.jp/v2/entities:search';
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const {kty,crv,x,y}=await crypto.subtle.exportKey('jwk',pair.publicKey);
  const uuid=crypto.randomUUID();
  const token=segment({typ:'dpop+jwt',alg:'ES256',jwk:{kty,crv,x,y}})+'.'+segment({
    iat:Math.floor(Date.now()/1000),jti:crypto.randomUUID(),htu:url,htm:'POST',uuid
  });
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(token));
  const response=await fetch(url,{method:'POST',signal:deadline(),headers:{'Content-Type':'application/json','X-Platform':'web',DPoP:token+'.'+packed(new Uint8Array(sig))},
    body:JSON.stringify({pageSize:30,pageToken:'',searchSessionId:crypto.randomUUID().replaceAll('-',''),source:'BaseSerp',serviceFrom:'suruga',laplaceDeviceUuid:uuid,
      searchCondition:{keyword,sort:'SORT_SCORE',order:'ORDER_DESC',status:['STATUS_ON_SALE']},withAuction:true})});
  if(!response.ok) throw Error('Mercari unavailable');
  const data=await response.json();
  if(!Array.isArray(data.items)) throw Error('Invalid Mercari results');
  return {items:data.items.filter(i=>/^m\d+$/.test(i.id)&&i.name).map(i=>({title:i.name,price:i.price,image:i.thumbnails?.[0]||'',url:'https://jp.mercari.com/item/'+i.id}))};
}
function mandarakeItems(rows) {
  return rows.filter(i=>/^\d+$/.test(i.idx??i.item_code)&&i.title&&Number(i.adult||0)===0).slice(0,30).map(i=>({
    title:i.title,price:i.price,image:new URL(i.thumbnail||i.thumnail||'','https://img.mandarake.co.jp/').href,
    url:'https://order.mandarake.co.jp/order/detailPage/item?itemCode='+(i.idx??i.item_code)
  }));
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
export async function productSearch(req,ctx,headers) {
  const params=new URL(req.url).searchParams;
  const q=(params.get('q')||'').trim(),shop=params.get('shop');
  if(req.method!=='GET'||!q||q.length>80||!['mercari','mandarake'].includes(shop)) return Response.json({},{status:400,headers});
  const cacheKey=new URL('/product-search',req.url);
  cacheKey.search=new URLSearchParams({shop,q});
  const cached=await caches.default.match(cacheKey.href);
  if(cached) return cached;
  try {
    const data=await (shop==='mercari'?mercari(q):mandarake(q));
    const result=Response.json(data,{headers:{...headers,'Cache-Control':'public, max-age=60'}});
    ctx.waitUntil(caches.default.put(cacheKey.href,result.clone()));
    return result;
  } catch {return Response.json({},{status:503,headers});}
}
