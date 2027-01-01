"""What the real Jinja makes of the templates in test/jinja.test.ts, with its own defaults.

python -I scripts/jinja-texts.py > test/fixtures/jinja/texts.json   (needs jinja2)
"""

import json
from importlib.metadata import version

from jinja2 import Environment

TEMPLATES = [
    "Hi {{ name }}.\n{% if polite %}\nBe kind.\n{% endif %}\nBye.\n",
    "Hi {{name}}.\n{%- if polite %}\nBe kind.\n{%- endif %}\nBye.\n\n",
    "{% if polite -%}\n  Be kind.\n{%- else -%}\n  Be brief.\n{%- endif %} Bye, {{- name -}} !",
    "{% if tone == 'formal' %}Dear{% elif tone == \"warm\" %}Hello{% elif polite %}Hi{% else %}Hey{% endif %} {{ name }}",
    "{% if not polite and tone != 'warm' or name == 'Ada' %}A{% else %}B{% endif %}",
    "{% if not (polite or tone) %}A{% else %}B{% endif %}{# a note #} C {#- another -#} D",
    "{% if tone is defined %}A{% endif %}{% if other is not defined %}B{% endif %}{% if tone is none %}C{% endif %}{% if tone is not none %}D{% endif %}",
    "{% if polite %}{% if tone %}[{{ tone }}]{% else %}[none]{% endif %}{% else %}no{% endif %}",
    "{% if count == 3 %}three{% endif %}{% if polite == true %}yes{% endif %}{% if count %}some{% endif %}",
    "{% if tone or name %}{{ name }}{% endif %}\r\n{% if (tone and polite) %}both{% endif %}\r\n",
    "{% for note in notes %}{{ loop.index }}. {{ note }}{% if not loop.last %}\n{% endif %}{% else %}No notes.{% endfor %} {{ name }}",
    "{%- for p in people -%}\n- {{ p.name }}{% if p.lead %} (lead){% endif %}, {{ p.age }}, {{ p.lead }}\n{% endfor %}{% if people %}{{ people.0.name }}{% endif %}",
    "{% for a, b in pairs %}{{ a }}={{ b }}{% for note in notes %}[{{ note }}{{ a }}]{% endfor %};{% endfor %}{% for k, v in areas.items() %}{{ k }}:{{ v }} {% endfor %}",
    "{% if notes %}{% for note in notes %}{{ note }}{% endfor %}{% endif %}{% if areas.north == 'Ada' %}N{% endif %}{% if people %}P{% endif %}",
    "{% if notes | length > 1 %}many{% elif notes|length == 1 %}one{% else %}none{% endif %}{% if count >= 3 and count < 12 %}!{% endif %}{% if 3 <= count %}?{% endif %}",
    "{% if name in ['Ada', \"Bo\"] %}known{% endif %}{% if 'x' not in notes %}no x{% endif %}{% if 'north' in areas %}N{% endif %}{% if 'd' in name %}d{% endif %}{% if not name in [] %}.{% endif %}",
    "{% for n in notes[-1:] %}{{ n }}|{% endfor %}{% for n in notes[:1] %}{{ n }}|{% endfor %}{% for n in notes[1:2] %}{{ n }}|{% endfor %}{% for n in notes[:] %}{{ loop.length }}{% endfor %}",
    "{% for p in people if p.lead and p.name != name %}{{ loop.index }}{{ p.name }}{% else %}nobody{% endfor %}{% for p in people if not p.lead %}{{ loop.last }}{{ p.name }}{% endfor %}{% for k, v in areas.items() if v == 2 %}{{ k }}{% endfor %}",
    "{{ notes | join(', ') }}/{{ notes|join }}/{{ notes | length }}/{{ name | upper }}/{{ name | lower | trim }}/{{ missing | default('none') }}/{{ name | default(\"x\") }}",
    "{{ people | tojson }} {{ pairs | tojson }} {{ areas|tojson }} {{ name | tojson }} {{ note | tojson }} {{ note | e }} {{ note | indent(3) }} {{ note | indent }}",
    "{% if missing | default(true) and polite %}A{% endif %}{% if missing | default('') %}B{% endif %}{% for n in notes %}{{ n | upper }}{% endfor %}",
    "{{ tone if tone else 'calm' }}/{{ 'a PR' if polite else \"this PR\" }}/{{ \"s\" if notes | length != 1 }}/{{ count if count is not none else 'none' }}/{{ 'A' if polite else 'B' if count else 'C' }}",
    "{{ (name if polite else 'nobody') | upper }}{% if (count if polite else 0) > 2 %}!{% endif %}{% for p in people %}{{ p.name if p.lead else '-' }}{% endfor %}{{ name if notes and not polite or count > 5 else '' }}",
    "{% set who = name | upper %}{% set line = 'Hi ' ~ who ~ ', ' ~ count ~ '!' %}{{ line }}{% if polite %}{% set who = 'P' %}{% endif %}{{ who }}{% for n in notes %}{% set who = n %}{{ who }}{% endfor %}{{ who }}",
    "{% set words = {\n  'formal': 'Dear ' ~ name,\n  \"warm\": 'Hello',\n} %}{{ words.get(tone, 'Hey') }}/{{ words.get(name, name) }}/{{ words['warm'] }}/{{ words.formal }}/{{ words.get('zz') }}/{{ words['zz'] }}{% if words.get('zz') %}no{% endif %}{% if tone in words %}!{% endif %}",
    "{% set steps = ['read', name, 'write'] %}{% for s in steps %}{{ loop.index }}.{{ s }} {% endfor %}{{ steps[0] }}{{ steps[-1] }}{{ steps | join('+') }}{% if steps | length > 2 %}:{% endif %}{{ areas['north'] }}",
    "{% set tone = 'x' if tone else 'y' %}{{ tone }}{% set n = 3 %}{% if count > n %}more{% endif %}{{ n }}",
    "{{ notes | join(\"\\n\") }}|{{ notes | join('\\n- ') }}|{{ name ~ \"\\t\" ~ name }}|{{ note | replace(\"\\n\", \" \") }}{% if \"\\n\" in note %}lines{% endif %}",
    "{{ notes | join(\"\\u2022 \") }}{{ notes | join('\\x41') }}{{ \"C:\\\\dir\" ~ name }}{{ notes | join(\"\\d\") }}{{ 'it\\'s ' ~ name }}{% set line = \"a\\\nb\" %}{{ line }}",
    "{% for p in people %}{{ p }}{% endfor %}{{ people | first }}{{ pairs[0] }}{% for a in pairs %}{{ a }}{% endfor %}",
    "{{ [1, 'a', true, none, 2.5, \"it's\", 'x\"y', name] }}{{ {'a': 1, 'b': [name]} }}{{ notes | first }}",
    "{{ 'it is' }}{{ true }}{{ False }}{{ none }}{{ name if polite else none }}{{ true if polite else false }}",
    "{{ name[0] }}{{ name[-1] }}{{ name[99] }}{% if count == 3 and polite == true %}!{% endif %}{% if tone == none %}no tone{% endif %}",
    "{{ [note, 'a\\nb\\\\', '\\u200b\\xa0\\x01'] }}",
    "{{ notes[:1] | join(',') }}|{{ notes[1:] | length }}|{{ notes[-2:] }}|{{ notes[::-1] }}|{{ notes[::2] }}|{{ name[:2] }}|{{ name[-2:] | upper }}|{{ note[1:3] }}|{{ name[5:] }}",
    "{% set n = 1 %}{{ notes[:n] }}{{ notes[n:][0] if notes[n:] }}{% if people %}{{ people[0].name }}{{ people[-1]['age'] }}{{ people[0].name[0] }}{% endif %}{{ ['a', 'b'][1] }}{{ (tone or name)[:3] }}{{ notes[5:1] }}{{ notes[-1:-9:-1] }}",
    "{{ count is number }}{{ name is string }}{{ notes is iterable }}{{ areas is mapping }}{{ notes is mapping }}{{ count is odd }}{{ count is even }}{{ count is divisibleby(3) }}{{ count is not divisibleby 2 }}",
    "{% if polite is true %}A{% endif %}{% if polite is false %}B{% endif %}{% if count is eq 3 %}C{% endif %}{% if count is gt(2) %}D{% endif %}{% if name is in ['Ada', 'Bo'] %}E{% endif %}{% if other is undefined %}F{% endif %}{% if name is not undefined %}G{% endif %}",
    "{{ 'abc' is lower }}{{ 'ABC' is upper }}{{ '1' is lower }}{{ count is le 3 }}{% for p in people %}{{ p.lead is true }}{{ p.age is integer }}{{ p.name is string }}{% endfor %}",
    "{{ notes | sort | join(',') }}|{{ notes | sort(reverse=true) }}|{{ notes | reverse | list }}|{{ ['b', 'A', 'a', 'C', 'c'] | sort }}|{{ ['b', 'A', 'a'] | sort(case_sensitive=true) }}|{{ ['b', 'A', 'a', 'B'] | unique | list }}|{{ name | reverse }}|{{ name | list }}",
    "{{ people | map(attribute='name') | join(', ') }}|{{ people | map(attribute='city', default='?') | list }}|{{ people | sort(attribute='age') | map(attribute='name') | list }}|{{ people | selectattr('lead') | list | length }}|{{ people | rejectattr('lead') | map(attribute='name') | list }}|{{ people | selectattr('age', 'ge', 1) | map(attribute='name') | list }}|{{ people | selectattr('name', 'equalto', 'Bo') | list }}",
    "{{ notes | map('upper') | join }}|{{ notes | map('replace', 'a', 'b') | list }}|{{ notes | select('in', ['x']) | list }}|{{ [0, 1, '', 'a'] | select | list }}|{{ [1, 2, 3, 4] | reject('odd') | list }}|{{ [3, 1, 2] | sum }}|{{ [3, 10, 2] | max }}|{{ ['b', 'C', 'a'] | min }}|{{ people | sum(attribute='age') }}|{{ [] | max }}",
    "{{ {'b': 1, 'A': 3, 'c': 2} | dictsort }}|{{ {'b': 1, 'A': 3} | dictsort(by='value', reverse=true) }}|{{ areas | items | list }}|{{ [1, 2, 3] | batch(2) | list }}|{{ [1, 2, 3] | batch(2, '-') | list }}|{{ people | join(', ', attribute='name') }}|{{ areas | list }}|{{ areas | join('+') }}|{{ pairs | map('first') | list }}|{{ pairs | map(attribute=1) | list }}",
    "{{ count | float }}|{{ '3.7' | int }}|{{ 'x' | int }}|{{ 'x' | int(default=5) }}|{{ 'x' | float }}|{{ 2.5 | round }}|{{ 3.5 | round }}|{{ 3.14159 | round(2) }}|{{ 2.675 | round(2) }}|{{ 0.125 | round(2) }}|{{ count | round(1) }}|{{ 2.1 | round(method='ceil') }}|{{ 7 | round(0, 'floor') }}|{{ -2.5 | abs }}|{{ count | abs }}|{{ 2.0 | int }}|{{ ' 4 ' | int }}",
    "{% set t = 'The quick brown fox jumps over' %}{{ t | truncate(12) }}|{{ t | truncate(12, true) }}|{{ t | truncate(27) }}|{{ t | truncate(25, leeway=0) }}|{{ t | truncate(9, end='…') }}|{{ t | wordcount }}|{{ \"it's a-b\" | wordcount }}|{{ name | truncate }}|{{ 'abcdefghijklmnop' | truncate(6) }}",
    "{{ '<p>Hi <b>you</b> &amp;\\n me</p><!-- x -->' | striptags }}|{{ name | center(7) }}|{{ name | center(8) }}|{{ 'abcd' | center(7) }}|{{ \"a b/c?d=é&(x)'\" | urlencode }}|{{ '--a-b--' | trim('-') }}|{{ 'a a a' | replace('a', 'b', 2) }}|{{ 'a\\n\\nb\\n' | indent(2, true) }}|{{ 'a\\n\\nb\\n' | indent(2, blank=true) }}|{{ 'a\\nb' | indent(first=true) }}",
    "{{ count + 1 }}|{{ count - 1 }}|{{ count * 2 }}|{{ count / 2 }}|{{ 7 // 2 }}|{{ -7 // 2 }}|{{ -7 % 3 }}|{{ 2 ** 3 }}|{{ -count }}|{{ 1 + 2 * 3 }}|{{ (1 + 2) * 3 }}|{{ 10 / 5 + 1 }}|{{ 1.5 + 1.5 }}|{{ 0.1 + 0.2 }}|{{ 7 - 2 - 1 }}|{{ notes | length + 1 }}|{{ 'x' ~ 2 * 3 }}|{{ -2 ** 2 }}|{{ 'a' + 'b' ~ 1 }}|{{ -2.5 | abs }}|{{ 3 + 2 is odd }}",
    "{{ 'a' + 'b' }}|{{ name + '!' }}|{{ notes + ['z'] }}|{{ '-' * 5 }}|{{ 1 < count < 5 }}|{{ 1 < count <= 12 == true }}|{% if 1 <= count <= 3 %}few{% endif %}|{{ count == 3 }}|{{ not polite }}|{{ name or 'none' }}|{{ (1, 2) }}|{{ (name,) }}",
    "{{ '%s has %d' % (name, count) }}|{{ '%.2f' % 2.5 }}|{{ '%5d|%05.1f|%%' % (count, 2.25) }}|{{ '%s, %s' | format(name, count) }}|{{ '%.1f' | format(count) }}|{{ '%s' % name }}",
    "{% for n in notes %}{{ loop.index + 10 }}{% if loop.index % 2 == 0 %}*{% endif %}{% endfor %}{% set total = people | length * 2 %}{{ total }}",
    "{{ name.upper() }}|{{ name.lower().title() }}|{{ \"it's a re-run\".title() }}|{{ '  a b '.strip() }}|{{ 'xaxx'.rstrip('x') }}|{{ 'xxax'.lstrip('x') }}|{{ ' a '.lstrip() }}|{{ note.replace(' ', '_') }}|{{ name.split(' ')[0] }}|{{ 'a  b c'.split() }}|{{ 'a,b,c'.split(',', 1) }}|{{ 'a\\nb\\n'.splitlines() }}|{{ ''.splitlines() }}",
    "{{ ', '.join(notes) }}|{{ '-'.join(['a', name]) }}|{% if name.startswith('A') %}A{% endif %}|{{ name.endswith(('o', 'a')) }}|{{ 'abcab'.find('ab') }}|{{ 'abcab'.find('z') }}|{{ 'abcab'.find('ca') }}|{{ 'abcab'.count('ab') }}|{{ [1, 2, 1].count(1) }}|{{ 'abc'.index('c') }}|{{ '12'.isdigit() }}|{{ ''.isdigit() }}",
    "{{ areas.items() | list }}|{{ areas.keys() | list | length }}|{{ areas.values() | list }}|{% for p in people %}{{ p.name.upper() }}{{ p.keys() | join(',') }}{% endfor %}{{ people[0].name.lower() if people }}|{{ {'a': 1}.items() | list }}|{{ ['b', 'a'].index('a') }}",
    "{% for i in range(3) %}{{ i }}{% endfor %}{% for i in range(1, 8, 3) %}{{ i }},{% endfor %}{% for i in range(count) %}{{ i }}{% else %}none{% endfor %}{{ range(5, 0, -2) | list }}{% for i in range(notes | length) %}{{ notes[i] }};{% endfor %}",
    "{% for n in notes | sort %}{{ n }};{% endfor %}{% for p in people | selectattr('lead') %}{{ p.name }}{% endfor %}{% for k in areas %}{{ k }}{% endfor %}{% for k, v in areas | dictsort %}{{ k }}{{ v }}{% endfor %}{% for c in ['p', name] %}{{ c }}{% endfor %}{% for n in notes | reverse if n != 'one' %}{{ loop.index }}{{ n }}{% endfor %}{% for a in notes[::2] %}{{ a }}{% endfor %}{% for a in notes + ['z'] %}{{ a }}{% endfor %}",
    "{% for n in ['a', 'a', 'b', 'c'] %}{{ loop.revindex }}{{ loop.revindex0 }}{{ loop.cycle('odd', 'even') }}{{ loop.previtem }}{{ loop.nextitem }}{% if loop.changed(n) %}new{% endif %}{{ loop.depth }}{% for m in notes %}{{ loop.depth }}{{ loop.depth0 }}{% endfor %};{% endfor %}{% for a, b in pairs %}{{ loop.nextitem }}{% if loop.previtem is defined %}p{% endif %}{% endfor %}",
    "{% for word in name.split() %}{{ word }}.{% endfor %}{% for line in note.splitlines() %}[{{ line }}]{% endfor %}{% for k, v in {'a': 1, 'b': 2}.items() %}{{ k }}{{ v }}{% endfor %}{% for c in 'xy' %}{{ c }}-{% endfor %}",
    "{% set intro %}Hi {{ name }}{% if polite %}, please{% endif %}{% endset %}{{ intro }}! {{ intro | upper }}{% set loud | upper | trim %} {{ name }} {% endset %}[{{ loud }}]",
    "{% set a, b = 1, name %}{{ a }}{{ b }}{% set x, y = pairs[0] if pairs else ('p', 'q') %}{{ x }}{{ y }}{% set ns = namespace(count=0, seen=[]) %}{% for n in notes %}{% set ns.count = ns.count + 1 %}{% if loop.first %}{% set ns.seen = ns.seen + [n] %}{% endif %}{% endfor %}{{ ns.count }}{{ ns.seen }}",
    "{% filter upper %}hi {{ name }}{% if polite %} x{% endif %}{% endfilter %}|{% filter indent(2) | replace('a', 'b') %}a\nb a{% endfilter %}|{% for n in notes %}{% set last %}{{ n }}.{% endset %}{{ last }}{% endfor %}{{ last is defined }}",
    "{% macro greet(who, mark='!') %}Hi {{ who }}{{ mark }}{% endmacro %}{{ greet(name) }}{{ greet('Al', '?') }}{{ greet(mark='.', who='Cy') }}{{ greet('x') | upper }}{% for n in notes %}{{ greet(n, loop.index) }}{% endfor %}{{ greet() }}",
    "{% set tone2 = 'kind' %}{% macro part(title, items=[], open=true) -%}\n## {{ title | title }}\n{% for i in items %}- {{ i }} ({{ tone2 }}, {{ name }})\n{% endfor %}{% if not open %}closed{% endif %}{% if who is defined %}?{% endif %}\n{%- endmacro %}{% set who = 1 %}{{ part('notes', notes) }}{{ part('none', open=false) }}{% if polite %}{{ part('p', [name ~ '!', 'b']) }}{% endif %}",
    "{% macro tree(n) %}{{ n }}{% if n > 0 %}{{ tree(n - 1) }}{% endif %}{% endmacro %}{{ tree(3) }}{% macro a(x) %}[{{ x }}]{% endmacro %}{{ a(a('q')) }}{{ a(x=notes | length) }}",
]
VARS = [
    {"name": "Ada", "note": "It's <b>é</b> & \"so\"\nline two\n\n  three\n", "polite": True, "tone": "formal", "count": 3, "notes": ["one", "two {{ x }}"], "people": [{"name": "Ada", "lead": True, "age": 36}, {"name": "Bo", "lead": False, "age": 4.5}], "pairs": [["a", 1], ["b", None]], "areas": {"north": "Ada", "south": 2}},
    {"name": "Bo", "note": "", "polite": False, "tone": "warm", "count": 0, "notes": [], "people": [], "pairs": [], "areas": {}},
    {"name": "Cy {{ x }}", "note": "\U0001f600 ok\u2028", "polite": True, "tone": None, "count": 12, "notes": ["x"], "people": [{"name": "", "lead": False, "age": 0}], "pairs": [["{{ a }}", "q"]], "areas": {"north": "Bo"}},
]

# {% tags %} on lines of their own, for trim_blocks and lstrip_blocks
BLOCKS = [
    "A\n  {% if polite %}\n    Be kind.\n  {% else %}\n    Be brief.\n  {% endif %}\n\nB {% if tone %}x{% endif %}\n{{ name }}\n",
    "  {% for n in notes %}\n- {{ n }}\n  {% endfor %}\n  {# note #}\n  C {# note #}\n\t{% if polite %}  {% if count %}\nD{% endif %}{% endif %}\n E",
    "A\n  {%+ if polite %}\nB\n  {% endif +%}\nC\n  {%- if polite -%}\n  D\n  {% endif -%}\n\n  {% if count %}\n  E{% endif %}  {{ name }}\n  {% if tone %}F{% endif %}\n",
]
env = Environment()
blocks = [
    {"template": t, "trim": trim, "lstrip": lstrip, "filled": [Environment(trim_blocks=trim, lstrip_blocks=lstrip).from_string(t).render(v) for v in VARS]}
    for t in BLOCKS + TEMPLATES for trim, lstrip in ((True, True), (True, False), (False, True))
]
print(json.dumps({"jinja2": version("jinja2"), "vars": VARS, "texts": [{"template": t, "filled": [env.from_string(t).render(v) for v in VARS]} for t in TEMPLATES], "blocks": blocks}, indent=1))
