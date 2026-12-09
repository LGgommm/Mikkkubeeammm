(() => {
  const form=document.querySelector('#product-search');
  const input=document.querySelector('#product-query');
  const panel=document.querySelector('#product-results');
  const results=document.querySelector('#market-results');
  let active;
  function closeSearch() {
    active?.abort();
    active=null;
    panel.hidden=true;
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
      const response=await fetch(window.MARKET_API+'/product-search?'+new URLSearchParams({shop,q}),{signal});
      if(!response.ok) throw Error();
      const data=await response.json();
      if(signal.aborted) return;
      const links=data.items.map(i=>productLink(i,shop)).filter(Boolean);
      status.textContent=(data.recentOnly?'일반 매물은 최근 입고분만 검색 · ':data.catalogueUnavailable?'경매만 검색 · ':'')+(links.length?links.length+'개':'검색 결과가 없어요.');
      group.append(...links);
    } catch {
      if(!signal.aborted) status.textContent=name+' 검색을 불러오지 못했어요. 다시 검색해 주세요.';
    }
  }
  form.addEventListener('submit',e=>{
    e.preventDefault();
    const q=input.value.trim();
    closeSearch();
    if(!q) return;
    active=new AbortController();
    input.blur();
    panel.hidden=false;
    searchShop('mercari','메루카리',q,active.signal);
    searchShop('mandarake','만다라케',q,active.signal);
  });
  input.addEventListener('input',()=>{if(!input.value.trim()) closeSearch();});
  document.querySelector('#exit-search').onclick=()=>{input.value='';closeSearch();form.querySelector('button').focus();};
})();
