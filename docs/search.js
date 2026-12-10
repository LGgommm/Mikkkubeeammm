(() => {
  const form=document.querySelector('#product-search');
  const input=document.querySelector('#product-query');
  const clear=document.querySelector('#clear-search');
  const panel=document.querySelector('#product-results');
  const results=document.querySelector('#market-results');
  const recent=document.querySelector('#recent-searches');
  const recentList=document.querySelector('#recent-search-list');
  const emptyRecent=document.querySelector('#no-recent-searches');
  const historyKey='market:recent-searches';
  const layoutKey='market:search-columns';
  const layoutOptions=panel.querySelectorAll('[data-columns]');
  const historyLimit=15;
  let active;
  let history=loadHistory();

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
      button.type='button';
      button.textContent=q;
      button.addEventListener('click',()=>{
        input.value=q;
        clear.hidden=false;
        openSearch(q);
        document.querySelector('#submit-search').focus({preventScroll:true});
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
    panel.hidden=true;
    recent.hidden=false;
    releaseProductMedia(results);
    results.replaceChildren();
    el('search-card-status').hidden=true;
  }
  function searchCard(item,shop,index) {
    if(typeof item?.title!=='string' || typeof item.url!=='string' || !item.title.trim()) return null;
    let url;
    try { url=new URL(item.url); } catch { return null; }
    const hosts=shop==='mercari'?['jp.mercari.com']:['order.mandarake.co.jp','ekizo.mandarake.co.jp'];
    if(url.protocol!=='https:' || !hosts.includes(url.hostname)) return null;
    const row={
      title:item.title,
      url:url.href,
      shop:shop==='mercari'?'mercari':'nakano',
      image:typeof item.image==='string' && item.image.startsWith('https://') ? item.image : '',
      price:item.price==null || item.price==='' ? undefined : Number(item.price),
      posted_at:Number.isFinite(item.posted_at) ? item.posted_at : undefined,
      auction:Boolean(item.auction)
    };
    const entry=document.createElement('li');
    const surface=document.createElement('div');
    surface.className='search-card-surface';
    surface.setAttribute('aria-hidden','true');
    entry.style.setProperty('--search-card-order',String(index*2));
    entry.append(surface,product(row,'search-'+shop),favoriteButton(row,feedSaved.has(row.url),true));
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
  async function searchShop(shop,name,q,signal) {
    const group=document.createElement('section'), heading=document.createElement('div');
    const title=document.createElement('h3'), status=document.createElement('small');
    const listings=document.createElement('ul');
    heading.className='heading';
    listings.className='products';
    title.textContent=name;
    status.setAttribute('role','status');
    status.textContent='검색 중…';
    heading.append(title,status);
    group.append(heading,listings);
    results.append(group);
    try {
      const url=new URL('/product-search',window.MARKET_API);
      url.search=new URLSearchParams({shop,q});
      let data;
      for(let attempt=0;attempt<45;attempt++) {
        const response=await fetch(url,{signal});
        if(!response.ok) throw Error();
        data=await response.json();
        if(!data.pending) break;
        status.textContent='메루카리 수집기에서 검색 중… 결과가 도착하면 자동으로 표시돼요.';
        url.searchParams.set('pending','1');
        await new Promise(resolve=>setTimeout(resolve,8000));
        if(signal.aborted) return;
      }
      if(data.pending) throw Error();
      if(signal.aborted) return;
      const cards=data.items.map((item,index)=>searchCard(item,shop,index)).filter(Boolean);
      status.textContent=(data.recentOnly?'일반 매물은 최근 입고분만 검색 · ':data.catalogueUnavailable?'경매만 검색 · ':'')+(cards.length?cards.length+'개':'검색 결과가 없어요.');
      listings.append(...cards);
    } catch {
      if(!signal.aborted) status.textContent=name+' 검색을 불러오지 못했어요. 다시 검색해 주세요.';
    }
  }
  function openSearch(q) {
    closeSearch();
    if(!q) return;
    active=new AbortController();
    rememberQuery(q);
    input.blur();
    recent.hidden=true;
    panel.hidden=false;
    window.scrollTo(0,0);
    searchShop('mercari','메루카리',q,active.signal);
    searchShop('mandarake','만다라케',q,active.signal);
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
  input.addEventListener('focus',()=>{recent.hidden=false;});
  input.addEventListener('input',syncQuery);
  clear.addEventListener('click',()=>{
    resetQuery();
    input.focus();
  });
  renderHistory();
  syncQuery();
  window.addEventListener('pageshow',syncQuery);
})();
