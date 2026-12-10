const el = id => document.getElementById(id);
const shops = {mercari:'메루카리',nakano:'만다라케'};
const validDeviceKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const cookiePath = new URL('.', location.href).pathname;
function saveDeviceKey(value) {
  localStorage.setItem('market-device',value);
  document.cookie='market_device_backup='+value+'; Path='+cookiePath+'; Max-Age=31536000; Secure; SameSite=Strict';
}
const storedKey=localStorage.getItem('market-device');
const backupKey=document.cookie.split('; ').find(part=>part.startsWith('market_device_backup='))?.split('=')[1];
let key=validDeviceKey(storedKey) ? storedKey : backupKey;
if(!validDeviceKey(key)) key=Array.from(crypto.getRandomValues(new Uint8Array(32)), b=>b.toString(16).padStart(2,'0')).join('');
saveDeviceKey(key);
async function api(path, body, signal, listTag) {
  if (!window.MARKET_API) throw Error('알림 서비스 배포를 기다리고 있어요.');
  const headers={Authorization:'Bearer '+key};
  if(body) headers['Content-Type']='application/json';
  if(listTag) headers['If-None-Match']=listTag;
  const response = await fetch(window.MARKET_API + path,{signal,cache:'no-store',method:body?'POST':'GET',headers,body:body && JSON.stringify(body)});
  if(path==='/state' && response.status===304) return null;
  if(!response.ok) {
    const error=Object.assign(Error('요청을 처리하지 못했어요 ('+response.status+').'),{status:response.status});
    if(['/state','/clear-alerts'].includes(path) && response.status===503) {
      const detail=await response.json().catch(()=>null);
      if(['daily_read_limit','daily_write_limit'].includes(detail?.error) && Number.isFinite(detail.retry_at)) error.retryAt=detail.retry_at;
    }
    throw error;
  }
  const data=await response.json();
  return path==='/state'?{state:data,tag:response.headers.get('ETag')}:data;
}
function button(label, fn) {
  const btn = document.createElement('button');
  btn.type='button';
  btn.className='ios-button';
  btn.textContent = label;
  btn.onclick = () => run(fn);
  return btn;
}
function controlIcon(path) {
  return '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="'+path+'"/></svg>';
}
function iconButton(label,path,action) {
  const control=button(label,action);
  control.classList.add('ios-button--icon');
  control.setAttribute('aria-label',label);
  control.title=label;
  control.innerHTML=controlIcon(path);
  return control;
}
function setFavoriteButton(control,saved) {
  const label=saved?'찜 해제':'찜';
  control.setAttribute('aria-label',label);
  control.title=label;
  control.setAttribute('aria-pressed',String(saved));
}
function favoriteButton(row,saved,fromSearch=false) {
  const control=iconButton(saved?'찜 해제':'찜',
    'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1Z',
    ()=>api('/favorite',{url:row.url,add:!saved}));
  control.classList.add('favorite-button');
  setFavoriteButton(control,saved);
  if(fromSearch) {
    control.dataset.searchFavorite=row.url;
    control.onclick=async()=>{
      if(control.disabled) return;
      const add=control.getAttribute('aria-pressed')==='false';
      const feedback=el('search-card-status');
      feedback.hidden=true;
      control.disabled=true;
      try {
        await api(add?'/favorite-link':'/favorite',add?{url:row.url}:{url:row.url,add:false},AbortSignal.timeout(15000));
        setFavoriteButton(control,add);
        await refresh();
      } catch {
        feedback.textContent='찜 목록을 변경하지 못했어요. 다시 눌러 주세요.';
        feedback.hidden=false;
      } finally {
        control.disabled=false;
      }
    };
  }
  return control;
}
function list(id,rows,make,empty) {
  el(id).replaceChildren(...(rows.length?rows.map(row=>{
    const li=document.createElement('li'); li.append(...make(row)); return li;
  }):[empty]));
}
function updateListingAge(time) {
  const minutes=Math.max(0,Math.floor((Date.now()/1000-Number(time.dataset.seconds))/60));
  const age=minutes<1?'방금':minutes<60?minutes+'분 전':minutes<1440?Math.floor(minutes/60)+'시간 전':Math.floor(minutes/1440)+'일 전';
  time.textContent=age+' '+time.dataset.kind;
}
const expandedProducts=new Set();
const reduceListingMotion=matchMedia('(prefers-reduced-motion: reduce)');
const motionEase=getComputedStyle(document.documentElement).getPropertyValue('--motion-ease').trim() || 'ease-out';
const listingTransition={duration:520,easing:'cubic-bezier(.28,.44,.32,1)'};
const descriptionTransition={duration:380,easing:motionEase};
async function closeSheet(sheet) {
  if(!sheet.open || sheet.classList.contains('closing')) return;
  const start=getComputedStyle(sheet);
  const opacity=start.opacity, transform=start.transform;
  const backdropOpacity=getComputedStyle(sheet,'::backdrop').opacity;
  sheet.style.setProperty('--exit-opacity',opacity);
  sheet.style.setProperty('--exit-transform',transform);
  sheet.style.setProperty('--exit-backdrop-opacity',backdropOpacity);
  sheet.classList.add('closing');
  const exit=sheet.getAnimations().find(animation=>animation.animationName==='sheet-exit');
  if(exit) await exit.finished.catch(()=>{});
  sheet.close();
  sheet.classList.remove('closing');
  for(const name of ['--exit-opacity','--exit-transform','--exit-backdrop-opacity']) sheet.style.removeProperty(name);
}
const productDetails=new Map();
const translatedTitles=new Map();
const mediaLoaders=new WeakMap();
const mediaObserver=new IntersectionObserver(entries=>{
  for(const entry of entries) {
    if(!entry.isIntersecting) continue;
    const load=mediaLoaders.get(entry.target);
    mediaObserver.unobserve(entry.target);
    mediaLoaders.delete(entry.target);
    if(entry.target.isConnected) load?.();
  }
},{rootMargin:'120px 0px'});
function deferMedia(target,load) {
  mediaLoaders.set(target,load);
  mediaObserver.observe(target);
}
function releaseProductMedia(container) {
  for(const thumb of container.querySelectorAll('.thumb')) {
    mediaObserver.unobserve(thumb);
    mediaLoaders.delete(thumb);
  }
}
function listingDetails(url,original=false) {
  const key=url+(original?' original':' translation');
  if(!productDetails.has(key)) {
    const request=api('/listing-details?url='+encodeURIComponent(url)+(original?'&original=1':''),
      undefined,AbortSignal.timeout(original?10000:35000))
      .then(detail=>{
        if(!detail.description || (!detail.translated && !detail.needsTranslation)) productDetails.delete(key);
        return detail;
      })
      .catch(error=>{productDetails.delete(key);throw error;});
    productDetails.set(key,request);
  }
  return productDetails.get(key);
}
const listingLayoutSettlers=new WeakMap();
function settleListingLayouts(container,except) {
  for(const card of container.querySelectorAll('.listing-card.animating')) {
    if(card!==except) listingLayoutSettlers.get(card)?.();
  }
}
function moveSearchGridCard(row,open) {
  row.style.removeProperty('--search-expanded-order');
  if(!open || !row.closest('#market-results[data-columns="2"]')) return;
  const neighbor=Array.from(row.parentElement.children).find(item=>
    item.offsetTop===row.offsetTop && item.offsetLeft<row.offsetLeft
  );
  if(neighbor) row.style.setProperty('--search-expanded-order',String(Number(getComputedStyle(neighbor).order)-1));
}

function product(row,listId) {
  const key=JSON.stringify([listId,row.keyword,row.url]);
  const card=document.createElement('div');
  card.className='listing-card';
  const layout=document.createElement('div');
  layout.className='listing-layout';
  const toggle=document.createElement('button');
  toggle.type='button';
  toggle.className='listing-toggle';
  const toggleLabel=document.createElement('span');
  toggleLabel.className='listing-toggle-label ios-button ios-button--compact ios-button--neutral';
  toggle.append(toggleLabel);
  const a=document.createElement('a');
  a.href=row.url;
  a.target='_blank';
  a.rel='noopener';
  a.className='listing-original ios-button ios-button--compact';
  a.innerHTML='원본 페이지'+controlIcon('M13 5h6v6m0-6-8 8M10 6H5v13h13v-5');
  const thumb=document.createElement('span');
  thumb.className='thumb';
  const media=document.createElement('span');
  media.className='thumb-media';
  media.textContent='사진 없음';
  thumb.append(media);
  const title=document.createElement('span');
  title.className='item-title';
  const price=document.createElement('strong');
  const match=row.title.match(/ \(([\d,]+)円\)$/);
  title.textContent=match ? row.title.slice(0,match.index) : row.title;
  const originalTitle=title.textContent;
  const subtitle=document.createElement('small');
  subtitle.className='translated-title';
  subtitle.lang='ko';
  title.append(subtitle);
  let titlePending=false;
  function loadTitle() {
    if(titlePending || subtitle.textContent || !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}a-z]/iu.test(originalTitle)) return;
    let request=translatedTitles.get(originalTitle);
    if(!request) {
      request=api('/listing-title?url='+encodeURIComponent(row.url),undefined,AbortSignal.timeout(30000))
        .then(result=>result.translatedTitle || '')
        .catch(()=>{translatedTitles.delete(originalTitle);return '';});
      translatedTitles.set(originalTitle,request);
    }
    titlePending=true;
    request.then(value=>{
      titlePending=false;
      if(!value || value===originalTitle || !card.isConnected) return;
      const apply=()=>{subtitle.textContent=value;};
      if(card.classList.contains('expanded')) setDescription(apply);
      else apply();
    });
  }
  price.textContent=Number.isFinite(row.price) ? '¥'+row.price.toLocaleString('ko-KR') : match ? '¥'+match[1] : '가격 확인';
  const source=document.createElement('small');
  source.className='source';
  const host=new URL(row.url).hostname;
  const surugaya=host==='www.suruga-ya.jp';
  const yahooSurugaya=host==='store.shopping.yahoo.co.jp' && new URL(row.url).pathname.match(/^\/suruga-ya\/([a-z0-9_-]{6,40})\.html$/i);
  const sourceName=row.searchShopName || (host==='jp.mercari.com' ? shops.mercari : host==='paypayfleamarket.yahoo.co.jp' ? 'JDirect Flea Market' : ['ekizo.mandarake.co.jp','order.mandarake.co.jp'].includes(host) ? shops.nakano : surugaya ? '스루가야' : yahooSurugaya ? '스루가야 · Yahoo점' : host);
  if(row.searchShopName) {
    const name=document.createElement('span');
    name.className='search-source-name';
    name.textContent=sourceName;
    source.append(name);
  } else source.textContent=sourceName;
  const seconds=row.posted_at || row.found_at;
  if(seconds>0) {
    const time=document.createElement('time');
    time.dataset.seconds=seconds;
    time.dataset.kind=row.posted_at?'등록':'발견';
    time.dateTime=new Date(seconds*1000).toISOString();
    if(row.searchShopName) {
      time.className='search-source-time';
      time.title=new Date(seconds*1000).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'medium',timeStyle:'short'})+' (한국 시간)';
    }
    updateListingAge(time);
    source.append(' ',time);
  } else if(row.searchShopName) {
    const time=document.createElement('span');
    time.className='search-source-time';
    time.textContent='등록 시간 미제공';
    source.append(time);
  }
  const mandarakeAuction=host==='ekizo.mandarake.co.jp';
  if(mandarakeAuction || row.auction) {
    const label=document.createElement('span');
    label.className='auction-label';
    label.textContent='경매 상품';
    source.prepend(label,' ');
  }
  if(row.catalogue_available===0) source.append(' · 품절');
  if('stock_available' in row && host==='order.mandarake.co.jp') {
    source.append(' · '+(row.stock_available===0?'품절 · 재입고 알림 대기':row.stock_available===1?'마지막 확인 시 재고 있음':'재입고 확인 대기'));
  }
  const description=document.createElement('section');
  description.className='listing-description';
  const heading=document.createElement('h3');
  heading.textContent='상품 설명';
  const text=document.createElement('p');
  description.append(heading,text);
  layout.append(toggle,thumb,title,a,price,source,description);
  card.append(layout);

  let layoutVersion=0, animations=[], pendingDescription, toggleDistance=0;
  let rowMotion=[], reveal, interrupted=false;
  function visibleHeight() {
    if(!reveal) return card.getBoundingClientRect().height;
    // The following row marks the boundary actually displayed by the compositor.
    const next=card.parentElement?.nextElementSibling;
    if(next && getComputedStyle(next.parentElement).display!=='grid') return next.getBoundingClientRect().top-card.getBoundingClientRect().top;
    const progress=reveal.animation.effect.getComputedTiming().progress ?? 0;
    return reveal.from+(reveal.to-reveal.from)*progress;
  }
  function releaseRows() {
    for(const animation of rowMotion) animation.cancel();
    rowMotion=[];
    if(reveal) {
      reveal.animation.cancel();
      reveal=undefined;
      card.style.removeProperty('height');
    }
    card.parentElement?.style.removeProperty('--motion-row-height');
    card.parentElement?.classList.remove('motion-row');
  }
  function animateHeight(from,to,timing) {
    const row=card.parentElement;
    const list=row?.parentElement;
    const offset=from-to;
    // Keep normal scroll geometry when shrinking would clamp the current scroll position.
    const holdSpace=interrupted && offset>0;
    const canReserveTarget=row?.nextElementSibling && (offset<0 ||
      (document.documentElement.scrollHeight-innerHeight-scrollY>offset &&
       list.getBoundingClientRect().bottom-row.getBoundingClientRect().bottom>offset));
    if(row && getComputedStyle(list).display!=='grid' && Math.abs(offset)>1 && (holdSpace || canReserveTarget)) {
      // On reversal keep the displayed height in flow until the clip and rows finish together.
      const reserved=holdSpace ? from : to;
      row.style.setProperty('--motion-row-height',reserved+'px');
      row.classList.add('motion-row');
      const followers=[];
      const limit=innerHeight+Math.abs(offset)+300;
      for(let next=row.nextElementSibling;next;next=next.nextElementSibling) {
        if(next.getBoundingClientRect().top>limit) break;
        followers.push(next);
      }
      const favorite=row.querySelector('.favorite-button');
      if(favorite) followers.push(favorite);
      for(const element of followers) {
        rowMotion.push(element.animate([
          {transform:`translate3d(0,${from-reserved}px,0)`},
          {transform:`translate3d(0,${to-reserved}px,0)`}
        ],{...timing,fill:'both',composite:element.getAnimations().some(a=>a.effect.target===element && a.id==='row-shift')?'add':'replace',id:'row-shift'}));
      }
      const full=Math.max(from,to);
      card.style.height=full+'px';
      const animation=card.animate([
        {clipPath:`inset(0 0 ${full-from}px 0)`},
        {clipPath:`inset(0 0 ${full-to}px 0)`}
      ],{...timing,fill:'both'});
      reveal={animation,from,to};
      animations.push(animation);
      return;
    }
    animations.push(card.animate([{height:from+'px'},{height:to+'px'}],timing));
  }
  function clearClosingDescription() {
    description.removeAttribute('style');
    description.hidden=!card.classList.contains('expanded');
  }
  function setDescription(update) {
    if(card.classList.contains('animating') && card.classList.contains('expanded')) {
      const height=visibleHeight();
      const target=layout.getBoundingClientRect().height;
      update();
      const next=layout.getBoundingClientRect().height;
      if(Math.abs(next-target)<1) return;
      const previous=animations.find(animation=>animation.effect.target===card);
      if(previous) {
        previous.cancel();
        animations=animations.filter(animation=>animation!==previous);
      }
      releaseRows();
      animateHeight(height,next,descriptionTransition);
      waitForLayout(++layoutVersion);
    } else if(card.classList.contains('animating')) {
      const previous=pendingDescription;
      pendingDescription=()=>{
        previous?.();
        update();
      };
    } else {
      animateLayout(update);
    }
  }
  const fadingLabels=new Map();
  function clearFadingLabels() {
    for(const copy of fadingLabels.values()) copy.remove();
    fadingLabels.clear();
  }
  function finishLayout(animatePending=true) {
    clearFadingLabels();
    releaseRows();
    interrupted=false;
    clearClosingDescription();
    card.classList.remove('animating','toggling');
    const update=pendingDescription;
    pendingDescription=undefined;
    if(update) {
      if(description.hidden || !animatePending) update();
      else animateLayout(update);
    }
  }

  listingLayoutSettlers.set(card,()=>{
    layoutVersion++;
    for(const animation of animations) animation.cancel();
    animations=[];
    finishLayout(false);
  });

  function animateLayout(update,moveContents=false) {
    const row=card.parentElement;
    const grid=moveContents && row?.closest('#market-results[data-columns="2"]') ? row.parentElement : null;
    if(grid) settleListingLayouts(grid,card);
    const oldDescription=description.getBoundingClientRect();
    const oldOpacity=description.hidden ? 0 : Number(getComputedStyle(description).opacity);
    const descriptionWasVisible=!description.hidden;
    const descriptionBefore=text.textContent;
    const canAnimate=!reduceListingMotion.matches && card.getClientRects().length>0;
    const surface=grid && row.querySelector('.search-card-surface');
    const favorite=grid && row.querySelector('.favorite-button');
    const gridElements=grid && canAnimate
      ? [...Array.from(grid.children).filter(item=>item!==row),surface,favorite].filter(Boolean)
        .map(element=>[element,element.getBoundingClientRect()])
      : [];
    const photo=media.querySelector('img');
    const visual=photo?.naturalWidth ? photo : media;
    const targets=canAnimate && moveContents
      ? [visual]
      : [];
    const labels=targets.length ? [title,price,source].map(element=>{
      const returning=fadingLabels.get(element);
      return {
        element, rect:element.getBoundingClientRect(),
        opacity:Number(getComputedStyle(element).opacity),
        display:getComputedStyle(element).display,
        filter:getComputedStyle(element).filter,
        returningFilter:returning ? getComputedStyle(returning).filter : 'none',
        returningOpacity:returning ? Number(getComputedStyle(returning).opacity) : 0
      };
    }) : [];
    const positions=targets.map(element=>element.getBoundingClientRect());
    const fromHeight=canAnimate ? visibleHeight() : 0;
    const reversing=moveContents && card.classList.contains('animating');
    if(moveContents) interrupted=reversing;
    const version=++layoutVersion;
    for(const animation of animations) animation.cancel();
    animations=[];
    clearFadingLabels();
    releaseRows();
    clearClosingDescription();
    update();
    if(!canAnimate) {
      finishLayout();
      return;
    }

    const toHeight=layout.getBoundingClientRect().height;
    const endPositions=targets.map(element=>element.getBoundingClientRect());
    const distance=Math.abs(fromHeight-toHeight);
    if(moveContents && !reversing) toggleDistance=distance;
    const timing=moveContents ? {
      ...listingTransition,
      duration:reversing && toggleDistance>0
        ? Math.max(110,Math.min(listingTransition.duration,listingTransition.duration*distance/toggleDistance))
        : listingTransition.duration
    } : descriptionTransition;
    if(grid) {
      for(const [element,before] of gridElements) {
        const after=element.getBoundingClientRect();
        if((before.bottom<0 && after.bottom<0) || (before.top>innerHeight && after.top>innerHeight)) continue;
        const dx=before.left-after.left,dy=before.top-after.top;
        const sx=element===surface ? before.width/after.width : 1;
        const sy=element===surface ? before.height/after.height : 1;
        if(!dx && !dy && sx===1 && sy===1) continue;
        animations.push(element.animate([
          {transformOrigin:'top left',transform:`translate3d(${dx}px,${dy}px,0) scale(${sx},${sy})`},
          {transformOrigin:'top left',transform:'none'}
        ],timing));
      }
    } else if(Math.abs(fromHeight-toHeight)>1) {
      animateHeight(fromHeight,toHeight,timing);
    }
    for(const [index,element] of targets.entries()) {
      const before=positions[index],after=endPositions[index];
      if(!before.width || !before.height || !after.width || !after.height) continue;
      const dx=before.left-after.left,dy=before.top-after.top;
      const scale=element===visual ? ` scale(${before.width/after.width},${before.height/after.height})` : '';
      animations.push(element.animate([
        {transformOrigin:'top left',transform:`translate3d(${dx}px,${dy}px,0)${scale}`},
        {transformOrigin:'top left',transform:'none'}
      ],timing));
    }
    if(labels.length) {
      const bounds=card.getBoundingClientRect();
      for(const {element,rect,opacity,display,filter,returningFilter,returningOpacity} of labels) {
        if(opacity>0) {
          const copy=element.cloneNode(true);
          copy.setAttribute('aria-hidden','true');
          Object.assign(copy.style,{
            position:'absolute',left:(rect.left-bounds.left)+'px',top:(rect.top-bounds.top)+'px',
            width:rect.width+'px',height:rect.height+'px',display,overflow:'hidden',
            opacity:'0',pointerEvents:'none'
          });
          card.append(copy);
          fadingLabels.set(element,copy);
          animations.push(copy.animate([
            {opacity,filter},
            {offset:.45,opacity:opacity*.8},
            {opacity:0,filter:'blur(8px)'}
          ],{duration:timing.duration*.33,easing:'cubic-bezier(.32,0,.67,1)',fill:'backwards'}));
        }
        const delay=returningOpacity>0 ? 0 : timing.duration*.30;
        const lift=card.classList.contains('expanded') && !returningOpacity ? 4 : 0;
        animations.push(element.animate([
          {opacity:returningOpacity,filter:returningOpacity>0 ? returningFilter : 'blur(8px)',transform:'translateY('+lift+'px)'},
          {opacity:1,filter:'blur(0px)',transform:'none'}
        ],{duration:timing.duration-delay,delay,easing:'cubic-bezier(.42,0,.45,1)',fill:'backwards'}));
      }
    }
    if(description.hidden && descriptionWasVisible && oldOpacity>0) {
      const bounds=card.getBoundingClientRect();
      description.hidden=false;
      Object.assign(description.style,{
        position:'absolute',margin:'0',pointerEvents:'none',
        left:(oldDescription.left-bounds.left)+'px',top:(oldDescription.top-bounds.top)+'px',
        width:oldDescription.width+'px'
      });
      animations.push(description.animate([{opacity:oldOpacity},{opacity:0}],timing));
    } else if(!description.hidden && (moveContents || text.textContent!==descriptionBefore)) {
      const start=moveContents ? oldOpacity : 0;
      animations.push(description.animate([
        {opacity:start,transform:'translateY('+((1-start)*5)+'px)'},
        {opacity:1,transform:'none'}
      ],timing));
    }
    if(!animations.length) {
      finishLayout();
      return;
    }
    card.classList.add('animating');
    if(moveContents) card.classList.add('toggling');
    waitForLayout(version);
  }
  function waitForLayout(version) {
    Promise.allSettled(animations.map(animation=>animation.finished)).then(()=>{
      if(version===layoutVersion) {
        animations=[];
        finishLayout();
      }
    });
  }

  let loading=false, hasDescription=false, descriptionTranslated=false, detailRetry;
  function showExpanded(open) {
    card.classList.toggle('expanded',open);
    toggle.setAttribute('aria-expanded',String(open));
    toggle.setAttribute('aria-label',(open?'접기: ':'상세 보기: ')+originalTitle);
    toggleLabel.hidden=!open;
    toggleLabel.textContent=open?'접기':'';
    a.hidden=description.hidden=!open;
    clearTimeout(detailRetry);
    if(open) loadTitle();
    if(!open || loading || descriptionTranslated) return;
    loading=true;
    if(!hasDescription) {
      heading.textContent='상품 설명';
      text.textContent='상품 설명 불러오는 중…';
    }
    function showDescription(detail) {
      setDescription(()=>{
        hasDescription=true;
        descriptionTranslated=Boolean(detail.translated);
        heading.textContent=detail.needsTranslation?'상품 설명 (번역 중)':detail.translated?'상품 설명':'상품 설명 (원문)';
        text.textContent=detail.description+(detail.shortened?'\n\n나머지 설명은 원본 페이지에서 확인해 주세요.':'');
      });
    }
    listingDetails(row.url,true).then(async detail=>{
      if(!detail.description) {
        setDescription(()=>{
          text.textContent=detail.pending?'상품 설명을 확인하고 있어요. 잠시 후 자동으로 다시 확인해요.':'원본 페이지에서 상품 설명을 확인해 주세요.';
        });
        if(detail.pending && card.classList.contains('expanded')) {
          detailRetry=setTimeout(()=>{
            if(card.isConnected && card.classList.contains('expanded')) showExpanded(true);
          },5000);
        }
        return;
      }
      showDescription(detail);
      if(!detail.needsTranslation) return;
      try {showDescription(await listingDetails(row.url));}
      catch {setDescription(()=>{heading.textContent='상품 설명 (원문)';});}
    }).catch(()=>{
      setDescription(()=>{
        text.textContent='설명을 불러오지 못했어요. 카드를 접었다 다시 열면 재시도해요.';
      });
    }).finally(()=>{loading=false;});
  }
  toggle.onclick=()=>{
    const open=toggle.getAttribute('aria-expanded')==='false';
    if(open) expandedProducts.add(key);
    else expandedProducts.delete(key);
    animateLayout(()=>{
      if(listId.startsWith('search-')) moveSearchGridCard(card.parentElement,open);
      showExpanded(open);
    },true);
  };
  showExpanded(expandedProducts.has(key));
  function photo(url) {
    deferMedia(thumb,()=>{
      const img=new Image();
      img.alt='';
      img.decoding='async';
      img.onerror=()=>{media.textContent='사진 없음';};
      img.src=url;
      media.replaceChildren(img);
    });
  }
  const url=new URL(row.url);
  const item=url.pathname.match(/^\/item\/(m\d+)$/);
  if(row.image && (url.hostname==='order.mandarake.co.jp' || listId.startsWith('search-'))) photo(row.image);
  else if(url.hostname==='jp.mercari.com' && item) photo('https://static.mercdn.net/item/detail/orig/photos/'+item[1]+'_1.jpg');
  else if(surugaya && /^\/product\/detail\/[\da-z]{6,20}$/i.test(url.pathname)) photo('https://www.suruga-ya.jp/database/photo.php?size=m&shinaban='+url.pathname.split('/').pop());
  else if(yahooSurugaya) photo('https://item-shopping.c.yimg.jp/i/j/suruga-ya_'+yahooSurugaya[1]);
  if(mandarakeAuction && (!row.image || !Number.isFinite(row.price))) {
    deferMedia(thumb,()=>{
      auctionCard(url).then(data=>{
        if(!thumb.isConnected) return;
        if(data.image && (!row.image || !listId.startsWith('search-'))) photo(data.image);
        if(data.price) price.textContent='경매 '+data.price;
      }).catch(()=>{});
    });
  }
  return card;
}
const shopLogos = new Map(Array.from(document.querySelectorAll('#shop-menu input'), box =>
  [box.value, box.closest('label').querySelector('img').src]));
const form=el('editor-form');
for(const row of el('shop-menu').querySelectorAll('label')) {
  const copy=row.cloneNode(true);
  copy.querySelector('input').removeAttribute('name');
  el('edit-shops').append(copy);
}
const shopBoxes=Array.from(el('edit-shops').querySelectorAll('input'));
let editing, pendingShopSave;
function restoreShopChoices(rows) {
  for(const box of shopBoxes) box.checked=rows.some(row=>row.shop===box.value);
}
function foldEditor() {
  if(!editing) return;
  if(editing.mode==='price') savePrice();
  editing.button.setAttribute('aria-expanded','false');
  editing.panel.classList.remove('expanded');
  editing.panel.inert=true;
  editing=null;
}
const priceLimit=1000000, defaultSliderLimit=500000, priceStep=5000;
let sliderLimit=defaultSliderLimit;
const money=n=>n.toLocaleString('ko-KR');
const priceInputs=[el('min-won'),el('max-won')];
const priceRanges=[el('range-low'),el('range-high')];
const pendingPrices=new Map();
function readPrices() {
  return priceInputs.map(input=>{
    const raw=input.value.replaceAll(',','').trim();
    return /^\d+$/.test(raw)?Number(raw):NaN;
  });
}
function validPrice(value) {
  return Number.isSafeInteger(value) && value>=0 && value<=priceLimit;
}
function setSliderLimit(upper) {
  sliderLimit=validPrice(upper)?Math.max(defaultSliderLimit,Math.ceil(upper/priceStep)*priceStep):defaultSliderLimit;
  for(const range of priceRanges) range.max=String(sliderLimit);
}
function syncRanges() {
  for(const input of priceInputs) input.parentNode.dataset.value=input.value.slice(0,9);
  const values=readPrices();
  if(!values.every(validPrice) || values[0]>values[1]) return;
  for(const [i, range] of priceRanges.entries()) {
    range.value=String(values[i]);
    range.setAttribute('aria-valuetext',money(values[i])+'원');
    range.parentNode.style.setProperty(i===0?'--lo':'--hi',(100*Number(range.value)/sliderLimit)+'%');
  }
  priceRanges[0].style.zIndex=values[0]===values[1] && values[1]>0?'1':'';
}
function samePrice(a,b) {
  return a && b && a[0]===b[0] && a[1]===b[1];
}
function priceMessage(keyword,message) {
  const status=editing?.keyword===keyword && editing.mode==='price'?'editor-status':'watch-feedback';
  el(status).textContent=message;
}
async function savePrice() {
  const editor=editing;
  if(editor?.mode!=='price') return;
  const {keyword}=editor;
  const values=readPrices();
  if(!values.every(validPrice) || values[0]>values[1]){
    priceMessage(keyword,values.every(validPrice)?'최소 가격은 최대 가격 이하여야 해요.':'0원부터 1,000,000원까지 입력해 주세요.');
    return;
  }
  const pending=pendingPrices.get(keyword);
  if(pending){
    pending.next=samePrice(values,pending.sending)?null:values;
    return;
  }
  if(samePrice(values,editor.savedPrice)) {
    if(!editor.legacyPrice) priceMessage(keyword,'');
    return;
  }
  const task={next:values,sending:null};
  pendingPrices.set(keyword,task);
  let saved=false;
  try {
    while(task.next){
      const value=task.sending=task.next;
      task.next=null;
      priceMessage(keyword,'가격 반영 중…');
      await api('/keyword-price',{keyword,min:value[0],max:value[1],currency:'KRW'},AbortSignal.timeout(15000));
      for(const row of editor.rows) [row.min_krw,row.max_krw]=value;
      if(editing?.keyword===keyword){
        editing.savedPrice=value;
        editing.legacyPrice=false;
      }
      saved=true;
    }
    priceMessage(keyword,'가격을 반영했어요.');
  } catch {
    priceMessage(keyword,'가격을 반영하지 못했어요. 다시 수정해 주세요.');
  } finally {
    pendingPrices.delete(keyword);
    if(saved) void run();
  }
}
function setRangePrice(index,value) {
  const prices=readPrices();
  const other=prices[1-index];
  const limit=validPrice(other)?other:Number(priceRanges[1-index].value);
  const price=index===0?Math.min(value,limit):Math.max(value,limit);
  priceInputs[index].value=money(price);
  priceRanges[index].value=String(price);
  syncRanges();
}
for(const [i,input] of priceInputs.entries()) {
  input.onfocus=()=>input.select();
  input.oninput=syncRanges;
  input.onblur=()=>{
    const value=readPrices()[i];
    if(validPrice(value)) input.value=money(value);
    if(i===1 && validPrice(value) && value>=readPrices()[0]) setSliderLimit(value);
    syncRanges();
    void savePrice();
  };
  input.onkeydown=event=>{
    if(event.key!=='Enter' || event.isComposing) return;
    event.preventDefault();
    input.blur();
  };
}
for(const [i,range] of priceRanges.entries()) {
  range.oninput=()=>setRangePrice(i,Math.round(Number(range.value)/priceStep)*priceStep);
  range.onchange=savePrice;
  range.onkeydown=event=>{
    const steps={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1,PageDown:-10,PageUp:10};
    if(!Object.hasOwn(steps,event.key) && event.key!=='Home' && event.key!=='End') return;
    event.preventDefault();
    const value=event.key==='Home'?0:event.key==='End'?sliderLimit:Number(range.value)+steps[event.key]*priceStep;
    setRangePrice(i,Math.min(sliderLimit,Math.max(0,value)));
    void savePrice();
  };
}
function editKeyword(keyword,rows,mode,panel,button,updateRows) {
  if(pendingShopSave) return;
  const same=editing?.button===button;
  foldEditor();
  if(same) return;
  panel.firstChild.append(form);
  panel.inert=false;
  editing={keyword,rows,mode,panel,button,updateRows};
  button.setAttribute('aria-expanded','true');
  const price=mode==='price';
  el('edit-shops').hidden=price;
  el('edit-prices').hidden=!price;
  restoreShopChoices(rows);
  const persisted=[rows[0].min_krw??0,rows[0].max_krw??defaultSliderLimit];
  const pending=pendingPrices.get(keyword);
  const initial=pending?.next??pending?.sending??persisted;
  editing.savedPrice=persisted;
  editing.legacyPrice=rows[0].min_yen!=null || rows[0].max_yen!=null;
  priceInputs.forEach((input,i)=>{input.value=money(initial[i]);});
  setSliderLimit(initial[1]);
  el('editor-status').textContent=price && editing.legacyPrice?'기존 엔화 조건은 가격을 수정하면 원화로 바뀌어요.':'';
  syncRanges();
  void panel.offsetHeight;
  panel.classList.add('expanded');
}
el('keyword-dialog').addEventListener('close',()=>{
  foldEditor();
  el('editor-parking').append(form);
});
el('edit-shops').onchange=async ()=>{
  const editor=editing;
  if(editor?.mode!=='shops' || pendingShopSave) return;
  const status=el('editor-status');
  const selected=shopBoxes.filter(box=>box.checked).map(box=>box.value);
  status.textContent='';
  if(!selected.length) {
    restoreShopChoices(editor.rows);
    status.textContent='상점을 하나 이상 선택해 주세요.';
    return;
  }
  if(editor.rows.some(row=>!selected.includes(row.shop)) && !confirm('선택 해제한 상점의 이 키워드와 관련 알림을 삭제할까요?')) {
    restoreShopChoices(editor.rows);
    return;
  }
  pendingShopSave=editor;
  for(const box of shopBoxes) box.disabled=true;
  status.textContent='상점 선택 반영 중…';
  try {
    await api('/keyword-shops',{keyword:editor.keyword,shops:selected},AbortSignal.timeout(15000));
  } catch {
    pendingShopSave=null;
    for(const box of shopBoxes) box.disabled=false;
    if(editing===editor) {
      restoreShopChoices(editor.rows);
      status.textContent='상점을 변경하지 못했어요. 다시 선택해 주세요.';
    }
    return;
  }
  editor.saved=true;
  await run();
  if(pendingShopSave===editor && editing===editor)
    status.textContent='상점을 변경했어요. 선택 목록을 다시 불러오는 중이에요.';
};
form.onsubmit=event=>{event.preventDefault();void savePrice();};
function watchCard([keyword, rows]) {
  const logos=document.createElement('span');
  logos.className='watch-logos';
  function renderLogos() {
    logos.replaceChildren(...Array.from(new Set(rows.map(row=>row.shop)),shop=>{
      const logo=new Image();
      logo.alt=shops[shop] || shop;
      logo.src=shopLogos.get(shop);
      return logo;
    }));
  }
  renderLogos();
  const name=document.createElement('span');
  name.className='watch-keyword';
  name.textContent=keyword;
  const togglePath=pause=>pause?'M9 5v14m6-14v14':'M8 5l11 7-11 7Z';
  const toggleLabel=pause=>keyword+(pause?' 일시정지':' 재개');
  const isActive=()=>rows.some(row=>row.active);
  function updateToggle() {
    const active=isActive();
    toggle.title=toggleLabel(active);
    toggle.setAttribute('aria-label',toggle.title);
    toggle.querySelector('path').setAttribute('d',togglePath(active));
  }
  function updateRows(nextRows) {
    rows.splice(0,rows.length,...nextRows);
    renderLogos();
    updateToggle();
  }
  async function apply(targets, path, body) {
    const results=await Promise.allSettled(targets.map(row=>api(path,body(row))));
    const failed=results.some(result=>result.status==='rejected');
    el('watch-feedback').textContent=failed?'일부 상점에 반영하지 못했어요. 목록을 확인해 주세요.':'';
    return !failed;
  }
  const toggle=iconButton(toggleLabel(isActive()),togglePath(isActive()),async ()=>{
      if(pendingShopSave) return;
      const pause=isActive();
      toggle.disabled=true;
      try {
        const ok=await apply(rows.filter(row=>Boolean(row.active)===pause),'/toggle',row=>({id:row.id,active:!pause}));
        if(ok) {
          for(const row of rows) row.active=!pause;
          updateToggle();
        }
      } finally {toggle.disabled=false;}
    });
  const remove=iconButton(keyword+' 삭제','M7 7l10 10M17 7 7 17',()=>{
    if(!pendingShopSave && confirm('등록한 모든 상점에서 이 키워드와 관련 알림을 삭제할까요?'))
      return apply(rows,'/delete',row=>({id:row.id}));
  });
  remove.classList.add('ios-button--destructive');
  const actions=document.createElement('div');
  actions.className='watch-actions';
  actions.append(toggle,remove);
  const options=document.createElement('div');
  options.className='watch-options';
  const panel=document.createElement('div');
  panel.className='watch-panel'; panel.inert=true;
  const body=document.createElement('div');
  body.className='panel-body'; panel.append(body);
  for(const [label,mode] of [['상점 선택','shops'],['가격','price']]) {
    const control=document.createElement('button');
    control.type='button';
    control.className='ios-button ios-button--compact ios-button--option';
    control.textContent=label;
    control.setAttribute('aria-expanded','false');
    control.onclick=()=>editKeyword(keyword,rows,mode,panel,control,updateRows);
    options.append(control);
  }
  return [logos,name,actions,options,panel];
}
const productSnapshots=new Map();
const pendingProductRenders=new Map();
function productList(id,rows,make,empty,signature) {
  clearTimeout(pendingProductRenders.get(id));
  pendingProductRenders.delete(id);
  const snapshot=JSON.stringify(signature);
  if(productSnapshots.get(id)===snapshot) return;
  if(el(id).querySelector('.listing-card.animating')) {
    pendingProductRenders.set(id,setTimeout(()=>productList(id,rows,make,empty,signature),80));
    return;
  }
  releaseProductMedia(el(id));
  list(id,rows,make,empty);
  productSnapshots.set(id,snapshot);
}
let watchSnapshot;
let feedHits=[], feedSaved=new Set(), availableWords=[];
const selectedShops=new Set(Object.keys(shops)), selectedWords=new Set();
const auctionCards=new Map();
function auctionCard(url) {
  const id=url.searchParams.get('index');
  if(!auctionCards.has(id) || Date.now()-auctionCards.get(id).at>60000){
    const entry={at:Date.now()};
    entry.request=api('/auction-card?id='+encodeURIComponent(id)).then(card=>{
      entry.yen=Number((card.price || '').replaceAll(',','').match(/^([0-9]+)円$/)?.[1]);
      return card;
    }).catch(error=>{auctionCards.delete(id);throw error;});
    auctionCards.set(id,entry);
  }
  return auctionCards.get(id).request;
}
function choiceButtons(id,values,selected) {
  const box=el(id);
  box.replaceChildren();
  for(const [value,label] of [[null,'전체'],...values]){
    const b=document.createElement('button');
    b.type='button';
    b.className='ios-button ios-button--compact ios-button--option';
    b.textContent=label;
    b.setAttribute('aria-pressed',String(value===null ? selected.size===0 : selected.has(value)));
    b.onclick=()=>{
      if(value===null) selected.clear();
      else if(selected.has(value)) selected.delete(value);
      else selected.add(value);
      choiceButtons(id,values,selected);
      renderFeed();
    };
    box.append(b);
  }
}
function showChoices(){
  const box=el('filter-shops');
  if(!box.childElementCount) {
    for(const label of el('shop-menu').querySelectorAll('label')) {
      const copy=label.cloneNode(true);
      const input=copy.querySelector('input');
      input.removeAttribute('name');
      input.onchange=()=>{
        if(input.checked) selectedShops.add(input.value);
        else selectedShops.delete(input.value);
        renderFeed();
      };
      box.append(copy);
    }
  }
  for(const input of box.querySelectorAll('input')) input.checked=selectedShops.has(input.value);
  choiceButtons('filter-words',availableWords.map(word=>[word,word]),selectedWords);
}
const filterTabs=document.querySelectorAll('#feed-filters .filter-tabs button');
for(const tab of filterTabs) {
  tab.onclick=()=>{
    const open=tab.getAttribute('aria-expanded')==='false';
    for(const other of filterTabs) {
      const selected=open && other===tab;
      other.setAttribute('aria-expanded',String(selected));
      el(other.getAttribute('aria-controls')).inert=!selected;
    }
    if(open) showChoices();
  };
}
el('filter-reset').onclick=()=>{
  for(const shop of Object.keys(shops)) selectedShops.add(shop);
  selectedWords.clear();
  el('filter-min').value=el('filter-max').value='';
  showChoices();renderFeed();
};
el('filter-min').oninput=el('filter-max').oninput=renderFeed;
showChoices();
let priceLookupRunning=false;
async function fillAuctionPrices(urls) {
  if(priceLookupRunning || !urls.length) return;
  priceLookupRunning=true;
  await Promise.allSettled(urls.slice(0,4).map(url=>auctionCard(new URL(url))));
  priceLookupRunning=false;
  // Continue only after a successful lookup; a subsequent poll retries failures.
  if(urls.slice(0,4).some(url=>auctionCards.has(new URL(url).searchParams.get('index')))) renderFeed();
}
function renderFeed(){
  const min=el('filter-min'),max=el('filter-max');
  const byPrice=Boolean(min && (min.value!=='' || max.value!==''));
  const inverted=byPrice && min.value!=='' && max.value!=='' && min.valueAsNumber>max.valueAsNumber;
  max?.setCustomValidity(inverted?'최고가는 최저가 이상으로 입력해 주세요.':'');
  const active=Boolean(byPrice || selectedShops.size!==Object.keys(shops).length || selectedWords.size);
  el('filter-price-button').classList.toggle('has-filter',byPrice);
  el('filter-shop-button').classList.toggle('has-filter',selectedShops.size!==Object.keys(shops).length);
  el('filter-word-button').classList.toggle('has-filter',selectedWords.size>0);
  el('filter-summary').hidden=!active;
  const unknown=[], hits=feedHits.filter(row=>{
    if(!selectedShops.has(row.shop)) return false;
    if(selectedWords.size && !selectedWords.has(row.keyword)) return false;
    if(!byPrice) return true;
    const amount=row.title.match(/([\d,]+)\s*円\)?$/);
    let yen=amount ? Number(amount[1].replaceAll(',','')) : NaN;
    if(!amount && row.url.startsWith('https://ekizo.mandarake.co.jp/')){
      const entry=auctionCards.get(new URL(row.url).searchParams.get('index'));
      yen=entry?.yen;
      if(yen===undefined || Date.now()-entry.at>60000) unknown.push(row.url);
    }
    return Number.isFinite(yen) && (!min.value || yen>=min.valueAsNumber) && (!max.value || yen<=max.valueAsNumber);
  });
  const saved=feedSaved;
  const empty=active ? (unknown.length?'가격 확인 중…':'선택한 조건에 맞는 매물이 없어요.') : '첫 수집 이후 발견한 새 매물이 여기에 표시돼요.';
  productList('hits',hits,r=>[product(r,'hits'),favoriteButton(r,saved.has(r.url))],empty,[empty,...hits.map(r=>[r.url,r.title,r.posted_at,r.found_at,r.image,r.catalogue_available,saved.has(r.url)])]);
  el('filter-count').textContent=inverted?'최고가는 최저가 이상으로 입력해 주세요.':hits.length+'개';
  if(!inverted) void fillAuctionPrices([...new Set(unknown)]);
}

let latestRefresh=0, failedRefreshes=0, retryListsAt=0;
let hasList=false, lastCachedState, listCacheOwner, displayedState, listTag;
const listCacheName='market-list-cache-v1';
function validListState(state) {
  return [state?.watches,state?.hits,state?.favorites].every(Array.isArray);
}
function showListStatus(message, secondary=message) {
  el('status').textContent=message;
  for(const id of ['stars-load-status','keyword-load-status']) {
    const status=el(id);
    if(status.textContent!==secondary) status.textContent=secondary;
    status.hidden=!secondary;
  }
}
function restoreListCache() {
  try {
    const raw=localStorage.getItem(listCacheName);
    const entry=JSON.parse(raw);
    if(entry?.owner===listCacheOwner && validListState(entry.state)) {
      renderListState(entry.state);
      if(/^(?:W\/)?"[a-f0-9]{64}"$/.test(entry.tag)) listTag=entry.tag;
      lastCachedState=raw;
    }
  } catch {
    // Browser storage is optional for loading the live list.
  }
}
function cacheListState(state) {
  if(!listCacheOwner) return;
  try {
    const raw=JSON.stringify({owner:listCacheOwner,state,tag:listTag});
    if(raw!==lastCachedState) localStorage.setItem(listCacheName,raw);
    lastCachedState=raw;
  } catch {
    // Storage restrictions or quota do not prevent live updates.
  }
}
async function refresh() {
  const request=++latestRefresh;
  try {
    if(!navigator.onLine) throw Error('offline');
    const result=await api('/state',undefined,AbortSignal.timeout(12000),listTag);
    if(request!==latestRefresh) return false;
    if(result) {
      if(!validListState(result.state)) throw Error('invalid list response');
      renderListState(result.state);
      listTag=result.tag;
      cacheListState(result.state);
    } else {
      document.querySelectorAll('.source time').forEach(updateListingAge);
    }
    failedRefreshes=0;
    retryListsAt=0;
    showListStatus('확인 '+new Date().toLocaleTimeString(),'');
    return true;
  } catch(error) {
    if(request!==latestRefresh) return false;
    failedRefreshes++;
    if(error.retryAt>Date.now()) {
      retryListsAt=error.retryAt;
      const reset=new Date(retryListsAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
      const message=hasList?'마지막으로 불러온 목록을 표시 중이에요.':'서버 목록을 불러오지 못했어요.';
      showListStatus(reset+' 재시도',message+' 서버 사용량 한도가 '+reset+'에 초기화돼요.');
    } else {
      const reason=navigator.onLine?'연결 실패':'오프라인';
      showListStatus(reason+' · 다시 확인 중',hasList?'마지막으로 불러온 목록을 표시 중이에요.':'목록에 연결하지 못했어요. 다시 확인 중이에요.');
    }
    return false;
  }
}
function renderListState(state) {
  displayedState=state;
  const {watches,hits,favorites}=state;
  const saved=new Set(favorites.map(row=>row.url));
  const groups=new Map();
  for(const watch of watches) {
    if(!groups.has(watch.keyword)) groups.set(watch.keyword,[]);
    groups.get(watch.keyword).push(watch);
  }
  if(pendingShopSave?.saved) {
    const editor=pendingShopSave;
    pendingShopSave=null;
    for(const box of shopBoxes) box.disabled=false;
    if(editing===editor) {
      const rows=groups.get(editor.keyword);
      if(rows?.length) {
        editor.updateRows(rows);
        restoreShopChoices(editor.rows);
        el('editor-status').textContent='';
      } else foldEditor();
    }
  }
  const nextWatchSnapshot=JSON.stringify(watches);
  if(!editing && watchSnapshot!==nextWatchSnapshot) {
    el('editor-parking').append(form);
    list('watches',Array.from(groups),watchCard,'등록한 키워드가 없어요.');
    watchSnapshot=nextWatchSnapshot;
  }
  feedHits=hits;
  feedSaved=saved;
  for(const control of document.querySelectorAll('[data-search-favorite]')) {
    setFavoriteButton(control,saved.has(control.dataset.searchFavorite));
  }
  availableWords=[...new Set([...groups.keys(),...hits.map(row=>row.keyword)].filter(Boolean))];
  if(!el('filter-panel-word').inert) showChoices();
  renderFeed();
  productList('stars',favorites,r=>[product(r,'stars'),favoriteButton(r,true)],'찜한 매물이 없어요.',favorites.map(r=>[r.url,r.title,r.posted_at,r.found_at,r.image,r.stock_available]));
  document.querySelectorAll('.source time').forEach(updateListingAge);
  hasList=true;
}
async function run(fn) {
  try {if(fn) await fn(); return await refresh();}
  catch(e){el('status').textContent=e.message;return false;}
}
const resetAlerts=el('reset-alerts');
resetAlerts.onclick=async()=>{
  if(!confirm('최근 알림 목록을 초기화할까요? 등록한 키워드와 찜 목록은 유지돼요.')) return;
  const feedback=el('reset-alerts-status');
  resetAlerts.disabled=true;
  feedback.textContent='알림 목록 초기화 중…';
  try {
    await api('/clear-alerts',{},AbortSignal.timeout(15000));
    latestRefresh++;
    listTag=null;
    if(displayedState) {
      const clearedState={...displayedState,hits:[]};
      renderListState(clearedState);
      cacheListState(clearedState);
    }
    feedback.textContent='알림 목록을 초기화했어요.';
    await run();
  } catch(error) {
    if(error.retryAt) {
      const reset=new Date(error.retryAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});
      feedback.textContent='서버 사용량 한도가 '+reset+'에 초기화돼요. 이후에 다시 시도해 주세요.';
    } else {
      feedback.textContent='알림 목록을 초기화하지 못했어요. 다시 시도해 주세요.';
    }
  } finally {
    resetAlerts.disabled=false;
  }
};
const favoriteLinkForm=el('favorite-link-form');
if(favoriteLinkForm) favoriteLinkForm.onsubmit=async event=>{
  event.preventDefault();
  const input=el('favorite-link-url'), feedback=el('favorite-link-status');
  const submit=favoriteLinkForm.querySelector('button[type="submit"]');
  if(submit.disabled) return;
  const url=input.value.trim();
  if(!url) return;
  submit.disabled=true;
  feedback.textContent='추가 중…';
  try {
    const result=await api('/favorite-link',{url},AbortSignal.timeout(15000));
    if(input.value.trim()===url) input.value='';
    feedback.textContent=result.added ? '찜 목록에 추가했어요.' : '이미 찜한 상품이에요.';
    await run();
  } catch(error) {
    feedback.textContent=error.status===400 ? '메루카리 또는 만다라케 상품 상세 링크를 입력해 주세요.' : '상품을 추가하지 못했어요. 다시 시도해 주세요.';
  } finally {submit.disabled=false;}
};
el('form').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  if(form.dataset.saving) return;
  const boxes=Array.from(form.querySelectorAll('input[name="shops"]:checked'));
  const keyword=el('word').value.trim();
  if(!keyword || !boxes.length) return;
  const feedback=el('watch-feedback');
  form.dataset.saving='true';
  feedback.textContent='등록 중…';
  try {
    const results=await Promise.allSettled(boxes.map(box=>api('/watch',{shop:box.value,keyword})));
    const failed=boxes.filter((box,i)=>results[i].status==='rejected');
    feedback.textContent=failed.length
      ? '등록 실패 · '+failed.map(box=>shops[box.value]).join(', ')+'. 다시 눌러 주세요.'
      : boxes.map(box=>shops[box.value]).join(', ')+'에 등록했어요.';
    if(!failed.length && el('word').value.trim()===keyword) el('word').value='';
    await run();
  } finally {delete form.dataset.saving;}
};
el('reload').onclick=async event=>{
  const control=event.currentTarget;
  control.disabled=true;
  control.setAttribute('aria-busy','true');
  el('status').textContent='확인 중…';
  try { await run(); }
  finally { control.disabled=false; control.removeAttribute('aria-busy'); }
};
let pollTimer;
let pollGeneration=0;
function scheduleRefresh() {
  const generation=++pollGeneration;
  clearTimeout(pollTimer);
  if(document.hidden) return;
  async function poll() {
    await run();
    const normalDelay=failedRefreshes ? Math.min(60000,2000 * 2 ** (Math.min(failedRefreshes,6)-1)) : 120000;
    const delay=Math.max(normalDelay,retryListsAt-Date.now()+5000);
    if(generation===pollGeneration && !document.hidden) pollTimer=setTimeout(poll,delay);
  }
  pollTimer=setTimeout(poll,0);
}
navigator.serviceWorker?.addEventListener('message',event=>{
  if(event.data?.type==='listing-added' && !document.hidden) scheduleRefresh();
});
document.addEventListener('visibilitychange',scheduleRefresh);
window.addEventListener('pageshow',event=>{if(event.persisted) scheduleRefresh();});
window.addEventListener('online',scheduleRefresh);
window.addEventListener('offline',scheduleRefresh);
async function startListUpdates() {
  try {
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
    listCacheOwner=Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
    if(!hasList) restoreListCache();
  } catch {
    // Older or restricted browser contexts can still fetch live.
  }
  if(hasList) showListStatus('목록 확인 중…','마지막으로 불러온 목록을 표시 중이에요.');
  scheduleRefresh();
}
void startListUpdates();

async function setupPush() {
  const enable=el('enable-push'), test=el('test-push'), status=el('push-status');
  if(!enable) return;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    status.textContent='아이폰은 Safari에서 홈 화면에 추가한 뒤 홈 화면 아이콘으로 열어 주세요.';
    return;
  }
  try {
    await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'});
    const reg=await navigator.serviceWorker.ready;
    const {key:publicKey}=await api('/push/key');
    const raw=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
    async function connected(sub) {
      await api('/push/subscribe',sub.toJSON());
      enable.hidden=true;
      test.hidden=false;
      status.textContent='이 기기에서 새 매물 푸시를 받아요.';
      let pendingTest=null, displayed=null;
      navigator.serviceWorker.addEventListener('message',event=>{
        if(pendingTest && event.data?.displayed===pendingTest) {
          displayed=pendingTest;
          status.textContent='이 기기에서 시험 알림 표시 요청을 완료했어요.';
        }
      });
      test.onclick=async()=>{
        test.disabled=true;
        try {
          pendingTest=crypto.randomUUID();
          const result=await api('/push/test',{endpoint:sub.endpoint,testId:pendingTest});
          if(!result.accepted) {
            if([404,410].includes(result.providerStatus) || ['VapidPkHashMismatch','BadDeviceToken'].includes(result.reason)) {
              await sub.unsubscribe();
              test.hidden=true;
              location.reload();
            } else if(result.stage==='empty') status.textContent='아직 수집된 매물이 없어요. 첫 수집 후 다시 눌러 주세요.';
            else if(result.stage==='subscription') status.textContent='기기 구독을 다시 연결해 주세요.';
            else if(result.stage==='network') status.textContent='서버에서 푸시 서비스에 연결하지 못했어요. 잠시 후 다시 눌러 주세요.';
            else if(result.stage==='prepare') status.textContent='서버 메시지 준비 실패 ('+result.error+').';
            else status.textContent='푸시 서비스 응답: HTTP '+result.providerStatus+(result.reason?' / '+result.reason:'');
          } else if(displayed!==pendingTest) status.textContent='푸시 서비스 접수 완료 · 기기 수신 대기 중';
        }
        catch(e) {status.textContent='시험 요청 오류: '+e.message;}
        finally {test.disabled=false;}
      };
    }
    let sub=await reg.pushManager.getSubscription();
    if(sub?.options.applicationServerKey && !raw.every((v,i)=>new Uint8Array(sub.options.applicationServerKey)[i]===v)) {
      await sub.unsubscribe();
      sub=null;
    }
    if(sub) return await connected(sub);
    enable.hidden=false;
    enable.onclick=async()=>{
      enable.disabled=true;
      try {
        const permission=await Notification.requestPermission();
        if(permission!=='granted') throw Error('기기 설정에서 매물 알림을 허용해 주세요.');
        await connected(await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:raw}));
      } catch(e){status.textContent=e.message;}
      finally {enable.disabled=false;}
    };
  } catch {status.textContent='푸시 설정을 불러오지 못했어요. 다시 열어 주세요.';}
}
setupPush();

el('backup-key')?.addEventListener('click',async()=>{
  const status=el('backup-status');
  try { await navigator.clipboard.writeText(key); status.textContent='복구코드를 복사했어요. 안전한 곳에 보관하세요.'; }
  catch {const input=el('restore-code');input.value=key;input.type='text';input.focus();input.select();status.textContent='선택된 복구코드를 복사하세요.';}
});
el('restore-key')?.addEventListener('click',async()=>{
  const input=el('restore-code'), candidate=input.value.trim(), status=el('backup-status');
  if(!validDeviceKey(candidate)){status.textContent='복구코드 64자리를 확인해 주세요.';return;}
  try {
    const response=await fetch(window.MARKET_API+'/state',{headers:{Authorization:'Bearer '+candidate}});
    if(!response.ok) throw Error();
    const data=await response.json();
    if(!data.watches.length && !data.hits.length && !data.favorites.length){status.textContent='이 코드에 저장된 목록이 없어요.';return;}
    if(candidate!==key && !confirm('이 브라우저에서 복구한 목록을 열까요? 현재 목록으로 돌아오려면 현재 복구코드를 보관해 주세요.')) return;
    const reg=await navigator.serviceWorker?.getRegistration();
    const subscription=await reg?.pushManager?.getSubscription();
    if(candidate!==key && subscription) await subscription.unsubscribe();
    saveDeviceKey(candidate);
    location.reload();
  } catch {status.textContent='목록을 확인하지 못했어요. 다시 시도해 주세요.';}
});
