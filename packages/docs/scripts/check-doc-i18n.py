#!/usr/bin/env python3
"""Verify a Venaryo docs static export without calling any external service."""
import argparse
from html.parser import HTMLParser
import json
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit

class Page(HTMLParser):
    def __init__(self, file):
        super().__init__(convert_charrefs=True)
        self.ids = set()
        self.links = []
        self.lang = None
        self.alternates = {}
        self.canonical = None
        self.noindex = False
        self.redirect = False
        self.fallback = False
        self.feed(file.read_text())
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if 'id' in a:
            self.ids.add(a['id'])
        if tag == 'html':
            self.lang = a.get('lang')
        if tag == 'a' and a.get('href'):
            self.links.append(a['href'])
        if tag == 'link' and a.get('rel') == 'alternate' and 'hreflang' in a:
            self.alternates[a['hreflang']] = a.get('href')
        if tag == 'link' and a.get('rel') == 'canonical':
            self.canonical = a.get('href')
        if tag == 'meta' and a.get('http-equiv','').lower() == 'refresh':
            self.redirect = True
        if tag == 'meta' and a.get('name') == 'robots':
            self.noindex |= 'noindex' in a.get('content','')
    def handle_data(self, data):
        if ('A tradução desta página ainda não está disponível' in data or
            'Esta tradução está em andamento' in data or
            'Este artigo histórico está disponível no idioma original' in data):
            self.fallback = True

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out', type=Path)
    ap.add_argument('--base-path', default='/Venaryo')
    ap.add_argument('--require-complete', action='store_true')
    args=ap.parse_args()
    out=args.out.resolve()
    base=args.base_path.rstrip('/')
    fake_origin='https://static-docs.invalid'
    pages = {}
    for f in out.rglob('index.html'):
        sub=f.parent.relative_to(out).as_posix()
        route='/' if sub == '.' else '/'+sub+'/'
        pages[route]=Page(f)
    missing=[]; anchor=[]; crossed=[]; seo=[]; incomplete=[]
    checked=0
    for route,page in pages.items():
        if route in ('/404/','/_not-found/'):
            continue
        pt=route.startswith('/pt-br/')
        if not page.redirect and page.lang != ('pt-BR' if pt else 'en'):
            seo.append((route,'lang',page.lang))
        pair=route[len('/pt-br'):] if pt else '/pt-br'+route
        if not page.redirect and pair not in pages:
            seo.append((route,'missing locale pair',pair))
        if not page.redirect and (not page.canonical or urlsplit(page.canonical).path!=base+route):
            seo.append((route,'canonical',page.canonical))
        for name in ('en','pt-BR','x-default'):
            if not page.redirect and name not in page.alternates:
                seo.append((route,'alternate',name))
        if pt and not page.redirect and (page.fallback or page.noindex):
            incomplete.append(route)
        for href in page.links:
            url=urlsplit(urljoin(fake_origin+base+route,href))
            if url.netloc != 'static-docs.invalid':
                continue
            if not url.path.startswith(base+'/') and url.path != base:
                missing.append((route,href,'basePath missing'))
                continue
            dest=unquote(url.path[len(base):]) or '/'
            normalized=dest.rstrip('/')+'/'
            target=pages.get(normalized)
            checked+=1
            if target is None:
                f=out/dest.lstrip('/')
                if not f.is_file():
                    missing.append((route,href,'not exported'))
                continue
            if pt and not normalized.startswith('/pt-br/'):
                crossed.append((route,href))
            if not pt and normalized.startswith('/pt-br/'):
                crossed.append((route,href))
            if url.fragment and unquote(url.fragment) not in target.ids:
                anchor.append((route,href))
    def release_urls(route):
        pref='https://github.com/isyuricunha/Venaryo/releases'
        return {link for link in pages[route].links if link.startswith(pref)}
    for route in ('/download/','/changelog/'):
        if release_urls(route)!=release_urls('/pt-br'+route):
            seo.append((route,'release URLs differ across locales'))
    for file, locale in [('api/search','en'),('api/search-pt-br','pt-br')]:
        data=(out/file).read_text()
        json.loads(data)
        if locale=='pt-br' and '/pt-br/' not in data:
            seo.append((file,'Portuguese search URLs missing'))
    print(json.dumps({'pages':len(pages),'localePairs':sum(r.startswith('/pt-br/') for r in pages),'linksChecked':checked,'missing':len(missing),'invalidAnchors':len(anchor),'crossLocale':len(crossed),'seo':len(seo),'incomplete':len(incomplete)},ensure_ascii=False))
    for label, problems in [('missing',missing),('anchor',anchor),('crossLocale',crossed),('seo',seo)]:
        if problems:
            print(label)
            for p in list(dict.fromkeys(problems))[:25]:print(' ',p)
    if incomplete:
        print('Incomplete localized routes:',', '.join(incomplete))
    return 1 if missing or anchor or crossed or seo or (args.require_complete and incomplete) else 0
if __name__=='__main__':
    raise SystemExit(main())
