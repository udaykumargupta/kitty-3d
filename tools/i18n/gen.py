# gen.py <extension dir> : write _locales/<loc>/messages.json from strings.py and point the manifest at them
import sys, os, json, importlib.util
here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('s', os.path.join(here, 'strings.py')); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
ext = sys.argv[1]
for loc, (name, desc) in m.S.items():
    d = os.path.join(ext, '_locales', loc); os.makedirs(d, exist_ok=True)
    msgs = {
        'extName': {'message': name, 'description': 'Extension name in the Chrome Web Store and chrome://extensions (max 75 characters). Keep the brand "Kitty 3D".'},
        'extDesc': {'message': desc, 'description': 'Store summary shown in search results (max 132 characters).'},
    }
    with open(os.path.join(d, 'messages.json'), 'w', encoding='utf-8') as f:
        json.dump(msgs, f, ensure_ascii=False, indent=2); f.write('\n')
mp = os.path.join(ext, 'manifest.json'); man = json.load(open(mp, encoding='utf-8'))
out = {}
for k, v in man.items():
    if k == 'name': out['name'] = '__MSG_extName__'; out['default_locale'] = 'en'; continue
    if k == 'short_name': out['short_name'] = 'Kitty 3D'; continue
    if k == 'description': out['description'] = '__MSG_extDesc__'; continue
    if k == 'default_locale': continue
    out[k] = v
with open(mp, 'w', encoding='utf-8') as f: json.dump(out, f, ensure_ascii=False, indent=2); f.write('\n')
print('wrote', len(m.S), 'locales into', ext)
