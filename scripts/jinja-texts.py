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
]
VARS = [
    {"name": "Ada", "polite": True, "tone": "formal", "count": 3},
    {"name": "Bo", "polite": False, "tone": "warm", "count": 0},
    {"name": "Cy {{ x }}", "polite": True, "tone": None, "count": 12},
]

env = Environment()
print(json.dumps({"jinja2": version("jinja2"), "vars": VARS, "texts": [{"template": t, "filled": [env.from_string(t).render(v) for v in VARS]} for t in TEMPLATES]}, indent=1))
