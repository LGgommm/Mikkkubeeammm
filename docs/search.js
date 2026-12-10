(() => {
  const form=document.querySelector('#product-search');
  const input=document.querySelector('#product-query');
  const clear=document.querySelector('#clear-search');
  const submit=document.querySelector('#submit-search');
  const panel=document.querySelector('#product-results');
  const results=document.querySelector('#market-results');
  const listing=document.querySelector('#market-search-list');
  const searchStatus=document.querySelector('#market-search-status');
  const mandarakeLink=document.querySelector('#mandarake-search-link');
  const mandarakeMore=document.querySelector('#mandarake-load-more');
  const surugayaLink=document.querySelector('#surugaya-search-link');
  const jdirectLink=document.querySelector('#jdirect-search-link');
  const minPrice=document.querySelector('#search-price-min');
  const maxPrice=document.querySelector('#search-price-max');
  const priceButton=document.querySelector('#search-price-button');
  const storeButton=document.querySelector('#search-store-button');
  const storeChoices=document.querySelector('#search-store-filter .filter-choices');
  const recent=document.querySelector('#recent-searches');
  const recentList=document.querySelector('#recent-search-list');
  const emptyRecent=document.querySelector('#no-recent-searches');
  const anchor=form.parentElement;
  const searchPage=anchor.parentElement;
  const tabs=document.querySelector('.page-tabs');
  const viewport=window.visualViewport;
  const historyKey='market:recent-searches';
  const layoutKey='market:search-columns';
  const layoutOptions=panel.querySelectorAll('[data-columns]');
  const historyLimit=15;
  const storeNames={mercari:'메루카리',mandarake:'만다라케',surugaya:'스루가야',jdirect:'JDirect Flea Market'};
  const mandarakeBranches={1:'나카노',4:'나고야',6:'시부야',7:'우메다',11:'후쿠오카',23:'그랜드 카오스',26:'라라라',27:'삿포로',28:'우쓰노미야',29:'고쿠라',30:'컴플렉스',32:'나유타',33:'CoCoo',34:'교토',35:'PUCK2',36:'오미야',55:'사라'};
  const stores=Object.keys(storeNames);
  const selectedStores=new Set();
  const resultCache=new Map();
  let active,currentQuery='',loadingMandarake=false,mandarakeNote='';
  let responses=new Map(), cards=new Map(), sortedRows=[];
  let history=loadHistory();
  let openScrollY=0, ignoreScrollUntil=0, touchStart=null;

  function fitRecent() {
    if(recent.inert) return;
    const visibleBottom=viewport ? viewport.offsetTop+viewport.height : window.innerHeight;
    const bottom=Math.min(visibleBottom,tabs.getBoundingClientRect().top);
    const space=Math.floor(bottom-form.getBoundingClientRect().bottom-58);
    recent.style.setProperty('--recent-list-space',space+'px');
  }
  function showRecent() {
    if(searchPage.inert || !recent.inert) return;
    openScrollY=window.scrollY;
    // Let iOS bring the focused field into view when the keyboard appears.
    ignoreScrollUntil=performance.now()+400;
    recent.inert=false;
    recentList.scrollTop=0;
    fitRecent();
  }
  function hideRecent(blur=false) {
    if(recent.inert) return;
    recent.inert=true;
    touchStart=null;
    if(blur && document.activeElement===input) input.blur();
  }
  function isHistoryScroll(target) {
    return recentList.contains(target) && recentList.scrollHeight>recentList.clientHeight+1;
  }

  function loadHistory() {
    try {
      const saved=JSON.parse(localStorage.getItem(historyKey));
      return Array.isArray(saved)
        ? saved.filter(q=>typeof q==='string' && q.trim() && q.length<=input.maxLength).slice(0,historyLimit)
        : [];
    } catch {
      return [];
    }
  }
  function renderHistory() {
    const rows=history.map(q=>{
      const row=document.createElement('li');
      const button=document.createElement('button');
      const label=document.createElement('span');
      button.type='button';
      button.innerHTML='<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
      label.textContent=q;
      button.append(label);
      button.addEventListener('click',()=>{
        input.value=q;
        clear.hidden=false;
        openSearch(q);
        submit.focus({preventScroll:true});
      });
      row.append(button);
      return row;
    });
    recentList.replaceChildren(...rows);
    recentList.hidden=!rows.length;
    emptyRecent.hidden=rows.length>0;
  }
  function rememberQuery(q) {
    history=[q,...history.filter(previous=>previous!==q)].slice(0,historyLimit);
    try { localStorage.setItem(historyKey,JSON.stringify(history)); } catch {}
    renderHistory();
  }
  function closeSearch() {
    active?.abort();
    active=null;
    currentQuery='';
    loadingMandarake=false;
    mandarakeNote='';
    panel.hidden=true;
    releaseProductMedia(results);
    listing.replaceChildren();
    listing.hidden=true;
    surugayaLink.hidden=true;
    mandarakeLink.hidden=true;
    mandarakeMore.hidden=true;
    jdirectLink.hidden=true;
    searchStatus.textContent='';
    responses.clear();
    cards.clear();
    sortedRows=[];
    el('search-card-status').hidden=true;
  }
  function normalizedResult(item,shop,rank) {
    if(typeof item?.title!=='string' || typeof item.url!=='string' || !item.title.trim()) return null;
    let url;
    try { url=new URL(item.url); } catch { return null; }
    const yahoo=shop==='surugaya' && url.hostname==='store.shopping.yahoo.co.jp' && /^\/suruga-ya\/[a-z0-9_-]{6,40}\.html$/i.test(url.pathname);
    const validPath=shop==='mercari'?url.hostname==='jp.mercari.com' && /^\/item\/m\d+$/.test(url.pathname)
      :shop==='jdirect'?url.hostname==='paypayfleamarket.yahoo.co.jp' && /^\/item\/z\d{5,20}$/.test(url.pathname)
      :shop==='surugaya'?yahoo || url.hostname==='www.suruga-ya.jp' && /^\/product\/detail\/[\da-z]{6,20}$/i.test(url.pathname)
      :url.hostname==='order.mandarake.co.jp' && url.pathname==='/order/detailPage/item' && /^\d+$/.test(url.searchParams.get('itemCode')||'') && !item.auction;
    if(url.protocol!=='https:' || url.username || url.password || url.port || !validPath) return null;
    const price=typeof item.price==='string' ? item.price.trim().replace(/[,￥¥円\s]/g,'') : item.price;
    const amount=price===null || price===undefined || price==='' ? NaN : Number(price);
    return {
      title:item.title,
      url:url.href,
      shop,
      rank,
      searchShopName:yahoo?'스루가야 · Yahoo점':shop==='mandarake' && Object.hasOwn(mandarakeBranches,item.branch) ? storeNames[shop]+' · '+mandarakeBranches[item.branch] : storeNames[shop],
      image:typeof item.image==='string' && item.image.startsWith('https://') ? item.image : '',
      price:Number.isFinite(amount) && amount>=0 ? amount : undefined,
      posted_at:Number.isFinite(item.posted_at) && item.posted_at>0 && item.posted_at<Date.now()/1000+3600 ? item.posted_at : undefined,
      auction:Boolean(item.auction)
    };
  }
  function searchCard(row) {
    const entry=document.createElement('li');
    const surface=document.createElement('div');
    surface.className='search-card-surface';
    surface.setAttribute('aria-hidden','true');
    entry.append(surface,product(row,'search-'+row.shop),favoriteButton(row,feedSaved.has(row.url),true));
    return entry;
  }
  function setColumns(columns) {
    if(results.dataset.columns!==columns) settleListingLayouts(results);
    results.dataset.columns=columns;
    for(const button of layoutOptions) button.setAttribute('aria-pressed',String(button.dataset.columns===columns));
  }
  try { setColumns(localStorage.getItem(layoutKey)==='2'?'2':'1'); }
  catch { setColumns('1'); }
  for(const button of layoutOptions) {
    button.addEventListener('click',()=>{
      setColumns(button.dataset.columns);
      try { localStorage.setItem(layoutKey,button.dataset.columns); } catch {}
    });
  }
  function applyFilters() {
    const min=minPrice.value===''?null:minPrice.valueAsNumber;
    const max=maxPrice.value===''?null:maxPrice.valueAsNumber;
    const minSet=Number.isFinite(min),maxSet=Number.isFinite(max);
    const inverted=minSet && maxSet && min>max;
    const filterPrice=minSet || maxSet;
    maxPrice.setCustomValidity(inverted?'최고가는 최저가 이상으로 입력해 주세요.':'');
    priceButton.classList.toggle('has-filter',filterPrice);
    storeButton.classList.toggle('has-filter',selectedStores.size>0);
    const enabled=shop=>!selectedStores.size || selectedStores.has(shop);
    let visible=0;
    for(const row of sortedRows) {
      const matches=enabled(row.shop) && (!filterPrice || !inverted && Number.isFinite(row.price) && (!minSet || row.price>=min) && (!maxSet || row.price<=max));
      cards.get(row.url).hidden=!matches;
      if(matches) visible++;
    }
    listing.hidden=!visible;
    const pending=[], failures=[], limited=[];
    for(const shop of stores.filter(enabled)) {
      const data=responses.get(shop);
      if(!data || data.pending) {
        pending.push(storeNames[shop]);
        if(data?.slow) limited.push(storeNames[shop]+' 응답 지연 중');
      }
      else if(data.failed && data.sourceUnavailable) limited.push(storeNames[shop]+' 사이트에 연결할 수 없음');
      else if(data.failed) failures.push(storeNames[shop]);
      else if(data.storeChannel==='yahoo') limited.push('스루가야는 Yahoo 공식점 재고·가격');
      else if(data.recentOnly || data.catalogueUnavailable) limited.push(data.recentOnly?'만다라케 전체 재고 조회 실패 · 최근 입고분만 표시':'만다라케 전체 재고 조회 실패');
    }
    const mandarake=responses.get('mandarake');
    mandarakeLink.hidden=!enabled('mandarake') || !(mandarake?.failed || mandarake?.recentOnly || mandarake?.catalogueUnavailable);
    const canLoadMore=enabled('mandarake') && mandarake?.scope==='catalogue' && Number.isInteger(mandarake.nextPage);
    mandarakeMore.hidden=!canLoadMore;
    mandarakeMore.disabled=loadingMandarake;
    mandarakeMore.textContent=loadingMandarake?'만다라케 매물 불러오는 중…':'만다라케 매물 더 보기';
    const surugaya=responses.get('surugaya');
    surugayaLink.hidden=!enabled('surugaya') || !(surugaya?.failed || surugaya?.pending || surugaya?.storeChannel==='yahoo');
    jdirectLink.hidden=!enabled('jdirect') || !responses.get('jdirect')?.failed;
    const notFullySearched=failures.length || limited.length;
    const state=inverted?'최고가는 최저가 이상으로 입력해 주세요.':visible?`${visible}개 매물`:pending.length?'매물 찾는 중…':canLoadMore?'지금까지 불러온 페이지에 조건이 맞는 매물이 없어요.':!sortedRows.length && notFullySearched?'확인된 매물이 없어요.':'조건에 맞는 매물이 없어요.';
    const catalogueLabel=enabled('mandarake') && mandarake?.scope==='catalogue'?'만다라케 통판 전체 재고에서 검색':'';
    searchStatus.textContent=[state,visible && pending.length?'추가 매물 찾는 중…':'',catalogueLabel,...limited,enabled('mandarake')?mandarakeNote:'',failures.length?failures.join(' · ')+' 불러오기 실패':''].filter(Boolean).join(' · ');
  }
  function setResponse(shop,data) {
    responses.set(shop,data);
    if(Array.isArray(data.items)) {
      const unique=new Map();
      for(const [source,response] of responses) (response.items||[]).forEach((item,i)=>{
        const row=normalizedResult(item,source,i);
        if(row && !unique.has(row.url)) unique.set(row.url,row);
      });
      sortedRows=[...unique.values()].sort((a,b)=>(b.posted_at||0)-(a.posted_at||0) || a.rank-b.rank || stores.indexOf(a.shop)-stores.indexOf(b.shop));
      for(const [index,row] of sortedRows.entries()) {
        if(!cards.has(row.url)) cards.set(row.url,searchCard(row));
        const card=cards.get(row.url);
        card.style.setProperty('--search-card-order',String(index*2));
        if(listing.children[index]!==card) listing.insertBefore(card,listing.children[index]||null);
      }
    }
    applyFilters();
  }
  function updateStoreButtons() {
    for(const button of storeChoices.querySelectorAll('button')) {
      const pressed=button.dataset.store?selectedStores.has(button.dataset.store):!selectedStores.size;
      button.setAttribute('aria-pressed',String(pressed));
    }
  }
  for(const [shop,name] of [['','전체'],...Object.entries(storeNames)]) {
    const button=document.createElement('button');
    button.type='button';
    button.className='ios-button ios-button--compact ios-button--option';
    button.dataset.store=shop;
    button.textContent=name;
    button.addEventListener('click',()=>{
      if(!shop || selectedStores.size===stores.length-1 && !selectedStores.has(shop)) selectedStores.clear();
      else if(selectedStores.has(shop)) selectedStores.delete(shop);
      else selectedStores.add(shop);
      updateStoreButtons();
      if(!panel.hidden) applyFilters();
      else storeButton.classList.toggle('has-filter',selectedStores.size>0);
    });
    storeChoices.append(button);
  }
  updateStoreButtons();
  for(const button of [priceButton,storeButton]) button.addEventListener('click',()=>{
    const open=button.getAttribute('aria-expanded')==='false';
    for(const filter of [priceButton,storeButton]) {
      const expanded=open && filter===button;
      filter.setAttribute('aria-expanded',String(expanded));
      el(filter.getAttribute('aria-controls')).inert=!expanded;
    }
  });
  for(const input of [minPrice,maxPrice]) input.addEventListener('input',()=>{
    if(!panel.hidden) applyFilters();
    else priceButton.classList.toggle('has-filter',minPrice.value!=='' || maxPrice.value!=='');
  });
  function pause(ms,signal) {
    return new Promise(resolve=>{
      const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};
      const timer=setTimeout(done,ms);
      signal.addEventListener('abort',done,{once:true});
    });
  }
  async function searchShop(shop,q,signal) {
    const key=JSON.stringify([shop,q]);
    const cached=resultCache.get(key);
    if(cached && cached.until>Date.now()) {setResponse(shop,cached.data);return;}
    try {
      const url=new URL('/product-search',window.MARKET_API);
      url.search=new URLSearchParams({shop,q});
      let data;
      const start=performance.now();
      for(let attempt=0;performance.now()-start<360000;attempt++) {
        const response=await fetch(url,{signal});
        if(!response.ok) {
          const error=await response.json().catch(()=>null);
          if(!signal.aborted) setResponse(shop,{failed:true,sourceUnavailable:Boolean(error?.sourceUnavailable)});
          return;
        }
        data=await response.json();
        if(!data.pending) break;
        if(attempt===0 || attempt===2) setResponse(shop,{pending:true,slow:attempt===2});
        url.searchParams.set('pending','1');
        await pause(attempt<2?2000:attempt<7?5000:9000,signal);
        if(signal.aborted) return;
      }
      if(signal.aborted) return;
      if(!Array.isArray(data?.items)) throw Error();
      if(resultCache.size>=60) resultCache.delete(resultCache.keys().next().value);
      resultCache.set(key,{data,until:Date.now()+90000});
      setResponse(shop,data);
    } catch {
      if(!signal.aborted) setResponse(shop,{failed:true});
    }
  }
  mandarakeMore.addEventListener('click',async()=>{
    const selected=responses.get('mandarake');
    if(!active || loadingMandarake || selected?.scope!=='catalogue' || !Number.isInteger(selected.nextPage)) return;
    const {signal}=active;
    const page=selected.nextPage;
    loadingMandarake=true;
    mandarakeNote='';
    applyFilters();
    try {
      const url=new URL('/product-search',window.MARKET_API);
      url.search=new URLSearchParams({shop:'mandarake',q:currentQuery,page});
      const response=await fetch(url,{signal});
      if(!response.ok) throw Error();
      const data=await response.json();
      if(data.scope!=='catalogue' || data.page!==page || !Array.isArray(data.items)) throw Error();
      if(!signal.aborted) setResponse('mandarake',{...data,items:[...selected.items,...data.items]});
    } catch {
      if(!signal.aborted) mandarakeNote='만다라케 다음 페이지를 불러오지 못했어요. 다시 눌러 주세요.';
    } finally {
      if(!signal.aborted) {loadingMandarake=false;applyFilters();}
    }
  });
  function openSearch(q) {
    hideRecent();
    closeSearch();
    if(!q) return;
    active=new AbortController();
    currentQuery=q;
    rememberQuery(q);
    input.blur();
    panel.hidden=false;
    window.scrollTo(0,0);
    surugayaLink.href='https://www.suruga-ya.jp/search?'+new URLSearchParams({category:'',search_word:q});
    mandarakeLink.href='https://order.mandarake.co.jp/order/listPage/list?'+new URLSearchParams({keyword:q,soldOut:'1',dispAdult:'0'});
    jdirectLink.href='https://paypayfleamarket.yahoo.co.jp/search/'+encodeURIComponent(q);
    applyFilters();
    for(const shop of stores) searchShop(shop,q,active.signal);
  }
  form.addEventListener('submit',e=>{
    e.preventDefault();
    openSearch(input.value.trim());
  });
  function syncQuery() {
    clear.hidden=!input.value;
    if(!input.value.trim()) closeSearch();
  }
  function resetQuery() {
    input.value='';
    syncQuery();
  }
  input.addEventListener('focus',showRecent);
  input.addEventListener('click',showRecent);
  input.addEventListener('input',()=>{
    syncQuery();
    if(input.value.trim()) hideRecent();
    else if(document.activeElement===input) showRecent();
  });
  submit.addEventListener('click',e=>{
    if(input.value.trim()) return;
    e.preventDefault();
    input.focus();
    showRecent();
  });
  clear.addEventListener('click',()=>{
    resetQuery();
    input.focus();
    showRecent();
  });
  document.addEventListener('pointerdown',e=>{
    if(e.pointerType!=='touch' && !anchor.contains(e.target)) hideRecent();
  });
  document.addEventListener('click',e=>{
    if(!anchor.contains(e.target)) hideRecent(true);
  });
  document.addEventListener('focusin',e=>{
    if(!anchor.contains(e.target)) hideRecent();
  });
  anchor.addEventListener('keydown',e=>{
    if(e.key!=='Escape' || recent.inert) return;
    e.preventDefault();
    if(recent.contains(document.activeElement)) input.focus({preventScroll:true});
    hideRecent();
  });
  window.addEventListener('wheel',e=>{
    if(!recent.inert && !e.ctrlKey && Math.abs(e.deltaY)>Math.abs(e.deltaX) && !isHistoryScroll(e.target)) hideRecent(true);
  },{passive:true});
  window.addEventListener('touchstart',e=>{
    if(recent.inert || e.touches.length!==1 || isHistoryScroll(e.target)) {
      touchStart=null;
      return;
    }
    const {clientX:x,clientY:y}=e.touches[0];
    touchStart={x,y};
  },{passive:true});
  window.addEventListener('touchmove',e=>{
    if(!touchStart || e.touches.length!==1) return;
    const {clientX:x,clientY:y}=e.touches[0];
    const horizontal=Math.abs(x-touchStart.x), vertical=Math.abs(y-touchStart.y);
    if(vertical>=9 && vertical>horizontal) hideRecent(true);
  },{passive:true});
  for(const event of ['touchend','touchcancel']) window.addEventListener(event,()=>{touchStart=null;},{passive:true});
  window.addEventListener('scroll',()=>{
    if(recent.inert) return;
    if(performance.now()<ignoreScrollUntil) openScrollY=window.scrollY;
    else if(Math.abs(window.scrollY-openScrollY)>4) hideRecent(true);
  },{passive:true});
  window.addEventListener('resize',fitRecent);
  viewport?.addEventListener('resize',fitRecent);
  viewport?.addEventListener('scroll',fitRecent);
  new MutationObserver(()=>{if(searchPage.inert) hideRecent(true);}).observe(searchPage,{attributes:true,attributeFilter:['inert']});
  renderHistory();
  syncQuery();
  window.addEventListener('pageshow',syncQuery);
})();
