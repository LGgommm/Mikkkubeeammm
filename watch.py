import asyncio
import json
import os
import re
import unicodedata
from decimal import Decimal, ROUND_HALF_UP
import shutil
import time
from concurrent.futures import ThreadPoolExecutor
from bs4 import BeautifulSoup
from urllib.parse import parse_qs, urljoin, urlsplit

import requests
from mercapi import Mercapi
from mercapi.requests import SearchRequestData as Search

def normalize(value):
    return ''.join(unicodedata.normalize('NFKC', value).casefold().split())

NEWS = 'https://www.mandarake.co.jp/dir/nkn/'
STOREFRONT = 'https://www.mandarake.co.jp/'
ORDER = 'https://order.mandarake.co.jp/order/'
DETAIL = ORDER + 'detailPage/item?itemCode='
AUCTION = 'https://ekizo.mandarake.co.jp/auction/item/itemInfoJa.html?index='

def product_link(href, base):
    url = urlsplit(urljoin(base, href))
    for prefix, key in ((DETAIL,'itemCode'), (AUCTION,'index')):
        expected = urlsplit(prefix)
        if (url.hostname, url.path) == (expected.hostname, expected.path):
            code = parse_qs(url.query).get(key, [''])[0]
            if re.fullmatch(r'[0-9]+', code):
                return prefix + code
    return None

def page(url, **kwargs):
    result = requests.get(url, headers={'User-Agent':'MarketAlerts/1.0'}, timeout=12, **kwargs)
    result.raise_for_status()
    return result

def catalogue(word):
    result = page(ORDER+'listPage/serchKeyWord', params={'soldOut':0,'keyword':word,'categoryCode':'00','lang':'ja'})
    final = urlsplit(result.url)
    if final.hostname != urlsplit(ORDER).hostname or not final.path.startswith('/order/listPage/'):
        raise ValueError('Catalogue unavailable')
    soup = BeautifulSoup(result.content, 'html.parser', from_encoding='utf-8')
    rows = {}
    for a in soup.select('a[href]'):
        url = product_link(a['href'],result.url)
        if not url or not url.startswith(DETAIL):
            continue
        text = a.get_text(' ',strip=True) or a.get('title') or (a.img.get('alt','') if a.img else '')
        if text:
            rows[url] = text
    return rows

def arrivals(stock,terms=()):
    from playwright.sync_api import sync_playwright, Error as BrowserError
    endpoint = 'https://tools.mandarake.co.jp/tools/newArrivalItems/'
    # No shop parameter requests the chain-wide feed, including newly added branches.
    items = []
    try:
        result = requests.post(endpoint, json={'adult':False,'stock_only':False,'count':100},
                               headers={'Origin':STOREFRONT.rstrip('/'),'Referer':STOREFRONT}, timeout=15)
        result.raise_for_status()
        payload = result.json()
        if payload.get('status') == 'success' and isinstance(payload.get('data'),list):
            items.extend(payload['data'])
    except (requests.RequestException,ValueError):
        pass
    binary = os.environ.get('MARKET_CHROME') or shutil.which('google-chrome') or shutil.which('chromium')
    try:
        if terms:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(executable_path=binary)
                tab = browser.new_page()
                tab.route('**/*',lambda route: route.continue_() if route.request.is_navigation_request() or
                          route.request.url.startswith(ORDER+'json/itemlist?') else route.abort())
                tab.goto(STOREFRONT,wait_until='domcontentloaded',timeout=25000)
                for term in dict.fromkeys(terms):
                    found=tab.evaluate("""term=>new Promise(resolve=>{
                      const callback='json_callback';
                      const script=document.createElement('script');
                      function finish(items) {
                        clearTimeout(timer);script.remove();delete window[callback];resolve(items);
                      }
                      const timer=setTimeout(()=>finish([]),15000);
                      window[callback]=r=>finish(Array.isArray(r.items)?r.items:[]);
                      script.onerror=()=>finish([]);
                      script.src='https://order.mandarake.co.jp/order/json/itemlist?'+new URLSearchParams({
                        callback,limit:20,offset:0,lang:'ja',keyword:term,category:'00',urikire_ari:1,adult_condition:0
                      });
                      document.head.append(script);
                    })""",term)
                    for item in found:
                        if str(item.get('adult',0))=='1':
                            continue
                        items.append({'shop':item.get('shop_code'),'item_code':item.get('idx'),'title':item.get('title'),'price':item.get('price'),
                                      'thumbnail':urljoin('https://img.mandarake.co.jp/',item.get('thumnail') or ''),
                                      'zaiko':item.get('zaiko'),'detail':item.get('detail')})
    except BrowserError as error:
        if not items: raise ValueError('Mandarake search unavailable') from error
    rows = {}
    for item in items:
        code = str(item.get('item_code',''))
        raw_quantity=item.get('zaiko')
        quantity=str(int(raw_quantity)) if isinstance(raw_quantity,bool) else str(raw_quantity)
        if str(item.get('adult',0))=='1' or not code.isdigit() or not quantity.isdigit():
            continue
        url = DETAIL+code
        stock[url] = {'available':int(quantity)>0,'image':item.get('thumbnail') or ''}
        descriptions = []
        for field in ('detail', 'condition'):
            raw = item.get(field)
            if isinstance(raw,str) and raw.strip():
                text = BeautifulSoup(raw,'html.parser').get_text('\n',strip=True)
                if text and not any(text in previous for previous in descriptions):
                    descriptions.append(text)
        if descriptions:
            stock[url]['description'] = '\n\n'.join(descriptions)[:6000]
        if item.get('title'):
            price = str(item.get('price','')).replace(',','')
            rows[url] = item['title'] + (f' ({int(price):,}円)' if price.isdigit() else '')
    return rows

def article_items(article):
    try:
        result = page(article)
    except requests.RequestException:
        return {}
    soup = BeautifulSoup(result.content, 'html.parser', from_encoding='utf-8')
    body = soup.select_one('[itemprop="articleBody"]')
    rows = {}
    if not body:
        return rows
    for a in body.select('a[href]'):
        url = product_link(a['href'],article)
        if not url:
            continue
        name = a.get_text(' ',strip=True)
        if not name or name.startswith('http') or name in ('こちら','通販はこちら'):
            block = a.find_parent('p')
            parts = list(block.stripped_strings) if block else []
            name = next((t for t in reversed(parts) if not t.startswith(('http','＜＜')) and t != name), '')
        if not name:
            title = soup.select_one('h1')
            name = title.get_text(' ',strip=True) if title else ''
        if name:
            rows[url] = name
    return rows

def mandarake(stock_feed=None,terms=()):
    rows = {}
    try:
        rows.update(arrivals(stock_feed if stock_feed is not None else {},terms))
    except (requests.RequestException,ValueError,KeyError):
        pass
    try:
        auctions = page('https://ekizo.mandarake.co.jp/auction/item/itemsListJa.html')
        soup = BeautifulSoup(auctions.content,'html.parser',from_encoding='utf-8')
        for link in soup.select('.title a[href]'):
            url = product_link(link['href'], auctions.url)
            title = link.get_text(' ',strip=True)
            if url and url.startswith(AUCTION) and title:
                rows[url] = title
    except requests.RequestException:
        pass
    try:
        soup = BeautifulSoup(page(NEWS).content,'html.parser',from_encoding='utf-8')
        articles = dict.fromkeys(urljoin(NEWS,a['href']) for a in soup.select('.post_block a[href]'))
        urls = [u for u in articles if re.fullmatch(r'https://(?:www\.)?mandarake\.co\.jp/dir/(?:cos/nkn|nkn)/[^?#]+\.html',u)]
        with ThreadPoolExecutor(max_workers=3) as pool:
            for items in pool.map(article_items,urls[:12]):
                for url,title in items.items():
                    rows.setdefault(url,title)
    except requests.RequestException:
        if not rows: raise
    return list(rows.items())

def stock_status(html, url):
    soup = BeautifulSoup(html,'html.parser',from_encoding='utf-8')
    states = set()
    def observe(value):
        state = str(value).rstrip('/').rsplit('/',1)[-1]
        if state in ('InStock','OutOfStock','SoldOut'):
            states.add(state=='InStock')
    for script in soup.select('script[type="application/ld+json"]'):
        try:
            data = json.loads(script.get_text())
        except ValueError:
            continue
        nodes = data if isinstance(data,list) else [data]
        for node in nodes:
            if not isinstance(node,dict): continue
            nodes.extend(node.get('@graph',[]) if isinstance(node.get('@graph'),list) else [])
            if node.get('@type')!='Product': continue
            offers = node.get('offers',[])
            for offer in offers if isinstance(offers,list) else [offers]:
                if not isinstance(offer,dict): continue
                target = offer.get('url') or node.get('url')
                if target and product_link(str(target),url)!=url: continue
                if not target and str(node.get('sku',''))!=url.split('=')[-1] and len(nodes)>1: continue
                observe(offer.get('availability'))
    for tag in soup.select('[itemprop="availability"]'):
        product = tag.find_parent(attrs={'itemtype':re.compile(r'/Product$')})
        if product and len(soup.select('[itemtype$="/Product"]'))==1:
            observe(tag.get('href') or tag.get('content') or tag.get_text(strip=True))
    for tag in soup.select('meta[property="product:availability"],meta[property="og:availability"]'):
        status=tag.get('content','').strip().casefold()
        if status in ('in stock','out of stock','sold out'):
            states.add(status=='in stock')
    return states.pop() if len(states)==1 else None

def inspect_stock(row, stock_feed):
    url = row['url']
    observation = {'url':url,'available':None,'at':time.time_ns()//1_000_000}
    if not re.fullmatch(re.escape(DETAIL)+r'[0-9]+',url):
        return observation
    if url in stock_feed:
        observation['available']=stock_feed[url]['available']
        return observation
    try:
        response = page(url)
        if product_link(response.url, url)==url:
            observation['available'] = stock_status(response.content,url)
    except requests.RequestException:
        pass
    return observation

def check_favorites(session,base,stock_feed,rows):
    if not rows: return
    with ThreadPoolExecutor(max_workers=3) as pool:
        observations=list(pool.map(lambda row: inspect_stock(row,stock_feed),rows))
    if observations:
        session.post(base+'/collector/restocks',json={'observations':observations},timeout=30).raise_for_status()

async def collect_mercari_descriptions(session,base,client):
    route=base+'/collector/mercari-descriptions'
    response=session.get(route,timeout=12)
    if response.status_code==404: return
    response.raise_for_status()
    urls=response.json()
    if not urls: return
    def page_description(url):
        try:
            result=page(url)
        except requests.RequestException:
            return None
        if result.url.split('?',1)[0]!=url:
            return None
        source=BeautifulSoup(result.content,'html.parser',from_encoding='utf-8')
        description=source.select_one('[data-testid="description"]')
        if not description:
            return None
        for line_break in description.find_all('br'):
            line_break.replace_with('\n')
        return description.get_text().strip()

    async def read(url):
        description=await asyncio.to_thread(page_description,url)
        if not description:
            try:
                listing=await asyncio.wait_for(client.item(url.rsplit('/',1)[-1]),timeout=8)
                description=listing.description if listing else None
            except Exception:
                description=None
        return {'url':url,'description':description}
    for offset in range(0,len(urls),3):
        items=await asyncio.gather(*(read(url) for url in urls[offset:offset+3]))
        session.post(route,json={'items':items},timeout=12).raise_for_status()

def mercari_search_page(keyword):
    response=page('https://jp.mercari.com/search',params={'keyword':keyword,'status':'on_sale'})
    soup=BeautifulSoup(response.content,'html.parser',from_encoding='utf-8')
    grid=soup.select_one('[data-testid="search-item-grid"]')
    if grid is None:
        raise ValueError('Missing Mercari search results')
    items=[]
    for cell in grid.select('[data-testid="item-cell"]'):
        link=cell.select_one('a[href]')
        title=cell.select_one('[data-testid="thumbnail-item-name"]')
        if not link or not title or not re.fullmatch(r'/item/m\d+',link['href']):
            continue
        price=cell.select_one('[data-testid="item-tile-price"]')
        amount=re.sub(r'[^0-9]','',price.get_text()) if price else ''
        code=link['href'].split('/')[-1]
        items.append({'title':title.get_text(strip=True),'url':'https://jp.mercari.com'+link['href'],
                      'price':int(amount) if amount else None,'image':f'https://static.mercdn.net/item/detail/orig/photos/{code}_1.jpg'})
        if len(items)==30:
            break
    return items

def surugaya_search_page(keyword):
    origin='https://www.suruga-ya.jp'
    response=page(origin+'/search',params={'category':'','search_word':keyword,'adult_s':'2'})
    soup=BeautifulSoup(response.content,'html.parser',from_encoding='utf-8')
    items, seen=[], set()
    for card in soup.select('.item'):
        link=card.select_one('.title a[href]')
        title=card.select_one('.product-name')
        if not link or not title:
            continue
        url=urlsplit(urljoin(origin,link['href']))
        code=re.fullmatch(r'/product/detail/([a-z0-9]{6,20})',url.path,re.IGNORECASE)
        if url.scheme!='https' or url.netloc!='www.suruga-ya.jp' or not code or code[1] in seen:
            continue
        amounts=[]
        for price in card.select('.item_price .price_teika strong'):
            match=re.search(r'[￥¥]\s*([\d,]+)',price.get_text(strip=True))
            if match:
                amounts.append(int(match[1].replace(',','')))
        name=title.get_text(' ',strip=True)
        if not amounts or not name:
            continue
        seen.add(code[1])
        items.append({'title':name,'price':min(amounts),'url':origin+url.path,
                      'image':origin+'/database/photo.php?size=m&shinaban='+code[1]})
        if len(items)==30:
            break
    count=soup.select_one('#search_header .hit')
    if not items and not (count and re.search(r'該当件数\s*[:：]\s*0件',count.get_text())):
        raise ValueError('Unrecognized Surugaya results')
    return items

def surugaya_yahoo_search_page(keyword):
    store='https://store.shopping.yahoo.co.jp/suruga-ya/'
    response=page(store+'search.html',params={'p':keyword})
    if not response.url.startswith(store+'search.html'):
        raise ValueError('Unexpected Surugaya Yahoo search URL')
    soup=BeautifulSoup(response.content,'html.parser',from_encoding='utf-8')
    tag=soup.find('script',id='__NEXT_DATA__')
    if not tag or not tag.string:
        raise ValueError('Missing Surugaya Yahoo search data')
    data=json.loads(tag.string)
    query=data.get('query') or {}
    state=data['props']['initialState']['bff']
    if query.get('storeid')!='suruga-ya' or normalize(query.get('p',''))!=normalize(keyword) or (state.get('storeResultHeader') or {}).get('url')!=store:
        raise ValueError('Unexpected Surugaya Yahoo store or keyword')
    blocks=(state.get('searchResults') or {}).get('items',{})
    rows=[row for batch in blocks.values() for block in batch if block.get('type')=='RESULT' for row in block['content']['items']]
    items,seen=[],set()
    for row in rows:
        if row.get('storeId')!='suruga-ya' or not isinstance(row.get('name'),str) or not row['name'].strip():
            continue
        price=row.get('price')
        if type(price) is not int or price<=0:
            continue
        stock=(row.get('quickView') or {}).get('stock') or {}
        if re.search(r'在庫なし|売り切れ|品切れ',stock.get('noTypeText') or ''):
            continue
        link=urlsplit(row.get('url') or '')
        if link.scheme!='https' or link.netloc!='store.shopping.yahoo.co.jp' or not re.fullmatch(r'/suruga-ya/[a-zA-Z0-9_-]{6,40}\.html',link.path) or link.path in seen:
            continue
        seen.add(link.path)
        image=(row.get('image') or {}).get('imageUrl') or ''
        if not re.match(r'^https://(?:item-)?shopping\.c\.yimg\.jp/',image):
            image=''
        items.append({'title':row['name'].strip(),'url':'https://store.shopping.yahoo.co.jp'+link.path,
                      'image':image,'price':price,'channel':'yahoo'})
        if len(items)==30:
            break
    if not items and not rows and (state.get('searchResultHeader') or {}).get('hitCount')!=0:
        raise ValueError('Unrecognized Surugaya Yahoo results')
    return items

async def service_product_search(session,base,client):
    route=base+'/collector/product-search'
    jobs=session.get(route,params={'surugaya':1},timeout=12)
    jobs.raise_for_status()
    async def search(job):
        shop=job.get('shop','mercari')
        stage='storefront'
        channel=None
        try:
            if shop=='surugaya':
                try:
                    items=await asyncio.to_thread(surugaya_search_page,job['q'])
                except (requests.RequestException,ValueError) as error:
                    response=getattr(error,'response',None)
                    main_status=response.status_code if response is not None else type(error).__name__
                    print('Product search:',shop,'main storefront',main_status,flush=True)
                    stage='Yahoo storefront'
                    channel='yahoo'
                    items=await asyncio.to_thread(surugaya_yahoo_search_page,job['q'])
            else:
                try:
                    result=await asyncio.wait_for(client.search(job['q'],status=[Search.Status.STATUS_ON_SALE]),15)
                    items=[{'title':i.name,'url':'https://jp.mercari.com/item/'+i.id_,
                            'price':i.real_price,'image':next(iter(i.thumbnails or []),''),
                            'posted_at':int(i.created.timestamp()) if i.created else None}
                           for i in result.items if re.fullmatch(r'm\d+',i.id_)][:30]
                except Exception:
                    items=await asyncio.to_thread(mercari_search_page,job['q'])
            stage='save'
            await asyncio.to_thread(lambda: session.post(route,json={**job,'items':items,'storeChannel':channel},timeout=12).raise_for_status())
        except requests.HTTPError as error:
            status=error.response.status_code if error.response is not None else None
            print('Product search:',shop,stage,'HTTP',status,flush=True)
            if shop=='surugaya' and stage=='Yahoo storefront' and status in (403,429):
                try:
                    await asyncio.to_thread(lambda: session.post(route,json={**job,'items':[],'sourceStatus':status},timeout=12).raise_for_status())
                except requests.RequestException as saving:
                    print('Product search:',shop,'save',type(saving).__name__,flush=True)
        except Exception as error:
            print('Product search:',shop,stage,type(error).__name__,flush=True)
    jobs=jobs.json()
    for offset in range(0,len(jobs),4):
        await asyncio.gather(*(search(job) for job in jobs[offset:offset+4]))

async def run():
    base = os.environ['MARKET_API'].rstrip('/')
    session = requests.Session()
    session.headers['Authorization'] = 'Bearer ' + os.environ['COLLECTOR_TOKEN']
    response = session.get(base + '/collector/watches', timeout=30)
    response.raise_for_status()
    client = Mercapi()
    try:
        await service_product_search(session,base,client)
    except requests.RequestException as error:
        print("Product search queue:",type(error).__name__,flush=True)
    try:
        await collect_mercari_descriptions(session,base,client)
    except requests.RequestException as error:
        print(f"Mercari description collection: {type(error).__name__}",flush=True)
    failed = False
    watches=response.json()
    favorites=session.get(base+'/collector/restocks',timeout=30)
    favorites.raise_for_status()
    favorites=favorites.json()
    terms=[w['keyword'] for w in watches if w['shop']=='nakano']
    # A saved item can leave the newest page. Search its title and compare the exact item code.
    terms.extend(re.sub(r' \([\d,]+円\)$','',f['title'])[:90] for f in favorites if f.get('title'))
    stock_feed={}
    searches={}
    feed=None
    auction_prices = {}
    won_per_yen = None
    for watch in watches:
        shop, word = watch['shop'], watch['keyword']
        try:
            posted = {}
            if shop == 'mercari':
                result = await client.search(word, sort_by=Search.SortBy.SORT_CREATED_TIME, status=[Search.Status.STATUS_ON_SALE])
                rows = [['https://jp.mercari.com/item/' + x.id_, f'{x.name} ({x.price:,}円)'] for x in result.items if re.fullmatch(r'm\d+', x.id_)]
                posted = {'https://jp.mercari.com/item/' + x.id_: int(x.created.timestamp()) for x in result.items if x.created}
            else:
                if feed is None:
                    try:
                        feed = await asyncio.to_thread(mandarake,stock_feed,terms)
                    except requests.RequestException:
                        feed = []
                if word not in searches:
                    searches[word]={}
                    if not any(all(normalize(t) in normalize(title) for t in word.split()) for _,title in feed):
                        try:
                            searches[word] = catalogue(word)
                        except (requests.RequestException,ValueError):
                            pass
                combined = dict(feed)
                combined.update(searches[word])
                rows = [(url,title) for url,title in combined.items() if all(normalize(term) in normalize(title) for term in word.split())]
            low, high = watch.get('min_yen'), watch.get('max_yen')
            krw = watch.get('max_krw') is not None
            if krw:
                low, high = watch['min_krw'], watch['max_krw']
                if won_per_yen is None:
                    quote = requests.get('https://api.frankfurter.dev/v1/latest', params={'base': 'JPY', 'symbols': 'KRW'}, timeout=15)
                    quote.raise_for_status()
                    won_per_yen = Decimal(str(quote.json()['rates']['KRW']))
                    if not won_per_yen.is_finite() or won_per_yen <= 0:
                        won_per_yen = None
                        raise ValueError('Invalid JPY/KRW exchange rate')
            if low is not None or high is not None:
                filtered = []
                for url, title in rows:
                    price_match = re.search(r'([\d,]+)\s*円\)?$', title)
                    amount = int(price_match[1].replace(',', '')) if price_match else None
                    if amount is None and url.startswith('https://ekizo.mandarake.co.jp/auction/item/itemInfoJa.html?index='):
                        if url not in auction_prices:
                            card = session.get(base + '/auction-card', params={'id': url.rsplit('=', 1)[1]}, timeout=25)
                            card.raise_for_status()
                            price = re.fullmatch(r'([\d,]+)円', card.json().get('price') or '')
                            auction_prices[url] = int(price[1].replace(',', '')) if price else None
                        amount = auction_prices[url]
                    if krw and amount is not None:
                        amount = (amount * won_per_yen).quantize(Decimal('1'), rounding=ROUND_HALF_UP)
                    if amount is not None and (low is None or amount >= low) and (high is None or amount <= high):
                        filtered.append([url, title])
                rows = filtered
            metadata = {url:stock_feed[url] for url,_ in rows if stock_feed and url in stock_feed} if shop=='nakano' else {}
            session.post(base + '/collector/results', json={'id':watch['id'], 'rows':rows, 'posted':posted,'catalogue':metadata}, timeout=30).raise_for_status()
        except Exception as error:
            print(f"Watch {watch['id']}: {type(error).__name__}", flush=True)
            failed = True
    if feed is None and favorites:
        try:
            await asyncio.to_thread(arrivals,stock_feed,terms)
        except (requests.RequestException,ValueError,KeyError):
            pass
    await asyncio.to_thread(check_favorites,session,base,stock_feed,favorites)
    if failed:
        raise SystemExit(1)

if __name__ == '__main__':
    asyncio.run(run())
