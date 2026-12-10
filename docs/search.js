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
    results.replaceChildren();
  }
  function productLink(item,shop) {
    const link=document.createElement('a');
    const url=new URL(item.url);
    if(url.protocol!=='https:'||!(shop==='mercari'?['jp.mercari.com']:['order.mandarake.co.jp','ekizo.mandarake.co.jp']).includes(url.hostname)) return null;
    link.className='search-item';
    link.href=url.href;
    link.target='_blank';
    link.rel='noopener noreferrer';
    if(item.image?.startsWith('https://')) {
      const img=new Image();
      img.alt=''; img.loading='lazy'; img.src=item.image;
      img.onerror=()=>img.remove();
      link.append(img);
    }
    const label=document.createElement('span');
    label.textContent=(item.auction?'[경매] ':'')+item.title;
    if(item.price!=null && item.price!=='' && Number.isFinite(Number(item.price))) {
      const price=document.createElement('strong');
      price.textContent='¥'+Number(item.price).toLocaleString('ko-KR');
      label.append(price);
    }
    link.append(label);
    return link;
  }
  async function searchShop(shop,name,q,signal) {
    const group=document.createElement('section'), heading=document.createElement('h3'), status=document.createElement('p');
    heading.textContent=name; status.setAttribute('role','status'); status.textContent='검색 중…';
    group.append(heading,status); results.append(group);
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
      const links=data.items.map(i=>productLink(i,shop)).filter(Boolean);
      status.textContent=(data.recentOnly?'일반 매물은 최근 입고분만 검색 · ':data.catalogueUnavailable?'경매만 검색 · ':'')+(links.length?links.length+'개':'검색 결과가 없어요.');
      group.append(...links);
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
  input.addEventListener('input',syncQuery);
  clear.addEventListener('click',()=>{
    resetQuery();
    input.focus();
  });
  document.querySelector('#exit-search').addEventListener('click',()=>{
    resetQuery();
    document.querySelector('#submit-search').focus();
  });
  renderHistory();
  syncQuery();
  window.addEventListener('pageshow',syncQuery);
})();
