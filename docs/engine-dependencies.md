# Зависимости дополнительных движков Windows x64

Программа загружает эти зависимости при использовании соответствующей функции. Файлы сред, исходные и изменённые веса в дистрибутив не включены. Изолированная базовая среда предназначена для дискового запуска и используется как основа дополнительных окружений. Загрузки идут из python.org, PyPI и официального репозитория колёс PyTorch. Рабочие проекты и системный Python для этого не изменяются.

[Манифест Windows](../src/engines/windows-312.json) закрепляет ссылки, размеры и SHA-256, в том числе отдельных файлов интерпретатора. Лицензии приводятся по поставляемым метаданным и не заменяют сопроводительные уведомления самих пакетов. Для сборок со встроенными библиотеками действуют также условия этих библиотек. Установленные wheel сохраняют собственные документы. При переносе или распространении пакетов либо весов сверяйте условия в исходной версии. В частности, [Heretic](https://github.com/p-e-w/heretic) поставляется по AGPL-3.0-or-later. Free Code запускает его локально отдельным процессом. Лицензии моделей применяются независимо.

| Компонент и ссылка на файл | Версия | Лицензия | Где используется |
| --- | --- | --- | --- |
| [CPython Embeddable](https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip) | 3.12.10 | PSF-2.0 | основа |
| [accelerate](https://files.pythonhosted.org/packages/29/8e/d77aa769cf76472ede10e73e5c27ed22587ff12091fdd7408bc390f41af7/accelerate-1.16.0-py3-none-any.whl) | 1.16.0 | Apache | Heretic |
| [aiohappyeyeballs](https://files.pythonhosted.org/packages/71/43/1947f06babed6b3f1d7f38b0c767f52df66bfb2bc10b468c4a7de9eceff2/aiohappyeyeballs-2.7.1-py3-none-any.whl) | 2.7.1 | PSF-2.0 | Heretic |
| [aiohttp](https://files.pythonhosted.org/packages/ae/ce/1f08114679d49655b30a6e0a29858375c94b82c1de1a0bd0a20c2fee8b02/aiohttp-3.14.5-cp312-cp312-win_amd64.whl) | 3.14.5 | Apache-2.0 AND MIT | Heretic |
| [aiosignal](https://files.pythonhosted.org/packages/fb/76/641ae371508676492379f16e2fa48f4e2c11741bd63c48be4b12a6b09cba/aiosignal-1.4.0-py3-none-any.whl) | 1.4.0 | Apache 2.0 | Heretic |
| [alembic](https://files.pythonhosted.org/packages/11/3c/8740f5b4e1bd57333e4f84265b9b6363da4f7cf70f5622dd1e2fde7a0bd5/alembic-1.20.1-py3-none-any.whl) | 1.20.1 | MIT | Heretic |
| [annotated-types](https://files.pythonhosted.org/packages/55/0d/2169574afa94e34f477ceba1e739ae508ddc920b8a54c9e8fa6427054fda/annotated_types-0.9.0-py3-none-any.whl) | 0.9.0 | MIT | Heretic |
| [anyio](https://files.pythonhosted.org/packages/7f/91/e3093099b1b5fc519da2d0a3c08068408f0e9693481ae7bce5ccfd444280/anyio-4.17.0-py3-none-any.whl) | 4.17.0 | MIT | Heretic |
| [attrs](https://files.pythonhosted.org/packages/92/bc/6d77147126e7a81d55e070bd81afc89fdfaf515864afa20c1c63c4b9188b/attrs-26.2.0-py3-none-any.whl) | 26.2.0 | MIT | Heretic |
| [certifi](https://files.pythonhosted.org/packages/6d/39/5eec3296860b94ac20bb8ed807725b88f6adfab3f343df592afd975f5f86/certifi-2026.11.20-py3-none-any.whl) | 2026.11.20 | MPL-2.0 | Heretic |
| [charset-normalizer](https://files.pythonhosted.org/packages/82/78/7913aa5816c1606298274f47caf208efdd4245a0da1e309a13e518cc007b/charset_normalizer-3.5.3-cp312-cp312-win_amd64.whl) | 3.5.3 | MIT | Heretic |
| [colorama](https://files.pythonhosted.org/packages/d1/d6/3965ed04c63042e047cb6a3e6ed1a63a35087b6a609aa3a15ed8ac56c221/colorama-0.4.6-py2.py3-none-any.whl) | 0.4.6 | BSD-3-Clause | Heretic |
| [coloredlogs](https://files.pythonhosted.org/packages/a7/06/3d6badcf13db419e25b07041d9c7b4a2c331d3f4e7134445ec5df57714cd/coloredlogs-15.0.1-py2.py3-none-any.whl) | 15.0.1 | MIT | медиа |
| [colorlog](https://files.pythonhosted.org/packages/d4/19/0b6647bf5e331521e55d2b63bfbdc210bd9cd605189273f03614a05f702d/colorlog-6.12.0-py3-none-any.whl) | 6.12.0 | MIT License | Heretic |
| [datasets](https://files.pythonhosted.org/packages/7b/b5/fefa518c809de7bced5cddb7c21c010da66fa2ae494bda96844a280cc6ce/datasets-4.4.2-py3-none-any.whl) | 4.4.2 | Apache 2.0 | Heretic |
| [dill](https://files.pythonhosted.org/packages/50/3d/9373ad9c56321fdab5b41197068e1d8c25883b3fea29dd361f9b55116869/dill-0.4.0-py3-none-any.whl) | 0.4.0 | BSD-3-Clause | Heretic |
| [filelock](https://files.pythonhosted.org/packages/98/67/9a25620cfe8714d1cbc824dfa137726f51c3f96907d03481d59dc4b9a826/filelock-4.7.0-py3-none-any.whl) | 4.7.0 | MIT | Heretic |
| [flatbuffers](https://files.pythonhosted.org/packages/e8/2d/d2a548598be01649e2d46231d151a6c56d10b964d94043a335ae56ea2d92/flatbuffers-25.12.19-py2.py3-none-any.whl) | 25.12.19 | Apache-2.0 | медиа |
| [frozenlist](https://files.pythonhosted.org/packages/b8/af/38e51a553dd66eb064cdf193841f16f077585d4d28394c2fa6235cb41765/frozenlist-1.8.0-cp312-cp312-win_amd64.whl) | 1.8.0 | Apache-2.0 | Heretic |
| [fsspec](https://files.pythonhosted.org/packages/eb/02/a6b21098b1d5d6249b7c5ab69dde30108a71e4e819d4a9778f1de1d5b70d/fsspec-2025.10.0-py3-none-any.whl) | 2025.10.0 | BSD-3-Clause | Heretic |
| [h11](https://files.pythonhosted.org/packages/04/4b/29cac41a4d98d144bf5f6d33995617b185d14b22401f75ca86f384e87ff1/h11-0.16.0-py3-none-any.whl) | 0.16.0 | MIT | Heretic |
| [heretic-llm](https://files.pythonhosted.org/packages/3c/d2/93cad9b1b71f5405e6879d67471294fc0a279d9f9b85f2cd913e005d28ef/heretic_llm-1.1.0-py3-none-any.whl) | 1.1.0 | AGPL-3.0-or-later | Heretic |
| [hf_transfer](https://files.pythonhosted.org/packages/a1/14/f1e15b851d1c2af5b0b1a82bf8eb10bda2da62d98180220ba6fd8879bb5b/hf_transfer-0.1.9-cp38-abi3-win_amd64.whl) | 0.1.9 | Apache-2.0 | Heretic |
| [httpcore](https://files.pythonhosted.org/packages/7e/f5/f66802a942d491edb555dd61e3a9961140fd64c90bce1eafd741609d334d/httpcore-1.0.9-py3-none-any.whl) | 1.0.9 | BSD-3-Clause | Heretic |
| [httpx](https://files.pythonhosted.org/packages/82/c6/dddba524648da23345e446e6413530474e19e44122dba752d34ae7c4ae57/httpx-0.29.0-py3-none-any.whl) | 0.29.0 | BSD-3-Clause | Heretic |
| [huggingface_hub](https://files.pythonhosted.org/packages/a8/af/48ac8483240de756d2438c380746e7130d1c6f75802ef22f3c6d49982787/huggingface_hub-0.36.2-py3-none-any.whl) | 0.36.2 | Apache | Heretic |
| [humanfriendly](https://files.pythonhosted.org/packages/f0/0f/310fb31e39e2d734ccaa2c0fb981ee41f7bd5056ce9bc29b2248bd569169/humanfriendly-10.0-py2.py3-none-any.whl) | 10.0 | MIT | медиа |
| [idna](https://files.pythonhosted.org/packages/30/a7/caf58945e4b58d65a2e1600a58874c054186ed409c4ea39de423a0862dcb/idna-3.22-py3-none-any.whl) | 3.22 | BSD-3-Clause | Heretic |
| [Jinja2](https://files.pythonhosted.org/packages/62/a1/3d680cbfd5f4b8f15abc1d571870c5fc3e594bb582bc3b64ea099db13e56/jinja2-3.1.6-py3-none-any.whl) | 3.1.6 | BSD-3-Clause | Heretic |
| [Mako](https://files.pythonhosted.org/packages/6d/a0/053d6af3e8f871e0073b4a36732d9e65be77a72e5434c31b94f6af78a6bb/mako-1.4.3-py3-none-any.whl) | 1.4.3 | MIT | Heretic |
| [markdown-it-py](https://files.pythonhosted.org/packages/18/9e/fe8e0e95757f448e97099819bdfcd0efeea28b85abb4944c13fa9165fe16/markdown_it_py-4.4.0-py3-none-any.whl) | 4.4.0 | MIT | Heretic |
| [MarkupSafe](https://files.pythonhosted.org/packages/3f/bf/62495e180b7000aaf30000fff849e933f74264638057176cf46852500adc/markupsafe-3.0.4-cp312-cp312-win_amd64.whl) | 3.0.4 | BSD-3-Clause | Heretic |
| [mdurl](https://files.pythonhosted.org/packages/b3/38/89ba8ad64ae25be8de66a6d463314cf1eb366222074cfda9ee839c56a4b4/mdurl-0.1.2-py3-none-any.whl) | 0.1.2 | MIT | Heretic |
| [mpmath](https://files.pythonhosted.org/packages/43/e3/7d92a15f894aa0c9c4b49b8ee9ac9850d6e63b03c9c32c0367a13ae62209/mpmath-1.3.0-py3-none-any.whl) | 1.3.0 | BSD | Heretic, медиа |
| [multidict](https://files.pythonhosted.org/packages/7a/9f/4df73f92cde041027e20c2639c89e4b49d83282ee11cc39b9c56362d2eb6/multidict-7.3.0-cp312-cp312-win_amd64.whl) | 7.3.0 | Apache-2.0 | Heretic |
| [multiprocess](https://files.pythonhosted.org/packages/bf/b6/5f922792be93b82ec6b5f270bbb1ef031fd0622847070bbcf9da816502cc/multiprocess-0.70.18-py312-none-any.whl) | 0.70.18 | BSD-3-Clause | Heretic |
| [networkx](https://files.pythonhosted.org/packages/7e/cd/fe58041e9011f307c490e3e17dd48cc516448f7c698a3f2d9d9d65d7e6a8/networkx-3.7-py3-none-any.whl) | 3.7 | BSD-3-Clause | Heretic |
| [numpy](https://files.pythonhosted.org/packages/36/fa/8c9210162ca1b88529ab76b41ba02d433fd54fecaf6feb70ef9f124683f1/numpy-2.2.6-cp312-cp312-win_amd64.whl) | 2.2.6 | BSD-3-Clause + bundled libraries | основа |
| [onnxruntime](https://files.pythonhosted.org/packages/5d/54/7139d463bb0a312890c9a5db87d7815d4a8cce9e6f5f28d04f0b55fcb160/onnxruntime-1.22.1-cp312-cp312-win_amd64.whl) | 1.22.1 | MIT | медиа |
| [optuna](https://files.pythonhosted.org/packages/fb/4d/2f5ceae39b004f14d84f6f6f9dec2d17f194074c10ccc82a64bb6162a64e/optuna-5.1.0-py3-none-any.whl) | 5.1.0 | MIT | Heretic |
| [packaging](https://files.pythonhosted.org/packages/ba/7b/5504f91c9c2733f693d7759e50ede5d27119d4da7e5836c46d3b5ff81d56/packaging-26.4-py3-none-any.whl) | 26.4 | Apache-2.0 OR BSD-2-Clause | Heretic, медиа |
| [pandas](https://files.pythonhosted.org/packages/c4/2f/df6247a8ae7aec2c14fe5adf0e423c0e66f72f9375e93bf96dde7f643699/pandas-3.1.2-cp312-cp312-win_amd64.whl) | 3.1.2 | BSD-3-Clause | Heretic |
| [pillow](https://files.pythonhosted.org/packages/5d/7b/25a221d2c761c6a8ae21bfa3874988ff2583e19cf8a27bf2fee358df7942/pillow-12.2.0-cp312-cp312-win_amd64.whl) | 12.2.0 | MIT-CMU | медиа |
| [prompt_toolkit](https://files.pythonhosted.org/packages/54/6f/84908cad2d6aa5144abcf7b42709fe4fdb459bc640ec7ac5786e7693dabc/prompt_toolkit-3.0.53-py3-none-any.whl) | 3.0.53 | BSD-3-Clause | Heretic |
| [propcache](https://files.pythonhosted.org/packages/58/7b/6e8ef26f6d510a7916064fec68d55fcbfbdf7eb01e377480d66a122152d8/propcache-0.5.4-cp312-cp312-win_amd64.whl) | 0.5.4 | Apache-2.0 | Heretic |
| [protobuf](https://files.pythonhosted.org/packages/76/5d/683efcd4798e0030c1bab27374fd13a89f7c2515fb1f3123efdfaa5eab57/protobuf-6.33.6-cp310-abi3-win_amd64.whl) | 6.33.6 | BSD-3-Clause | медиа |
| [psutil](https://files.pythonhosted.org/packages/b4/90/e2159492b5426be0c1fef7acba807a03511f97c5f86b3caeda6ad92351a7/psutil-7.2.2-cp37-abi3-win_amd64.whl) | 7.2.2 | BSD-3-Clause | Heretic |
| [pyarrow](https://files.pythonhosted.org/packages/f1/32/f816d0ae062a1cf85a5f936648ed5e20cf4c46c93c38910f5449a6686a27/pyarrow-27.0.0-cp312-cp312-win_amd64.whl) | 27.0.0 | Apache-2.0 | Heretic |
| [pydantic](https://files.pythonhosted.org/packages/8a/8c/824a686c4ba815ddb0722f9e66272088bccd4e1ae1d2f7015375e4a4fc7f/pydantic-2.14.4-py3-none-any.whl) | 2.14.4 | MIT | Heretic |
| [pydantic_core](https://files.pythonhosted.org/packages/65/9d/666343e8bf3c1540f82e3a7bd1d3a844746e6827889c9b0a68561795e933/pydantic_core-2.50.5-cp312-cp312-win_amd64.whl) | 2.50.5 | MIT | Heretic |
| [pydantic-settings](https://files.pythonhosted.org/packages/6a/0b/68db489df72df2c69d5b47aa295578b5892b1aa23384d1266b30ff96498c/pydantic_settings-2.17.0-py3-none-any.whl) | 2.17.0 | MIT | Heretic |
| [Pygments](https://files.pythonhosted.org/packages/1e/69/7571ad1e4f4bc84a53d917d18e4cf0b75c2c71b2ee5baeb44637a91c47f6/pygments-2.21.1-py3-none-any.whl) | 2.21.1 | BSD-2-Clause | Heretic |
| [pyreadline3](https://files.pythonhosted.org/packages/5a/dc/491b7661614ab97483abf2056be1deee4dc2490ecbf7bff9ab5cdbac86e1/pyreadline3-3.5.4-py3-none-any.whl) | 3.5.4 | BSD-3-Clause | медиа |
| [python-dateutil](https://files.pythonhosted.org/packages/2f/a9/52b89563d154433d79b51ed1eb4842bf7334cb2696891a7fe135618853d7/python_dateutil-4.0.0-py3-none-any.whl) | 4.0.0 | BSD-3-Clause | Heretic |
| [python-dotenv](https://files.pythonhosted.org/packages/d8/a4/fcf237989bf55cbec89815d0520bc804748ff216537b905b8bc1efa902b6/python_dotenv-1.2.5-py3-none-any.whl) | 1.2.5 | BSD-3-Clause | Heretic |
| [PyYAML](https://files.pythonhosted.org/packages/53/e8/1f393fa258c0f26d284e8d511b928106754871d2b62a1bb3365aaf220540/pyyaml-6.0.5-cp312-cp312-win_amd64.whl) | 6.0.5 | MIT | Heretic |
| [questionary](https://files.pythonhosted.org/packages/3c/26/1062c7ec1b053db9e499b4d2d5bc231743201b74051c973dadeac80a8f43/questionary-2.1.1-py3-none-any.whl) | 2.1.1 | MIT | Heretic |
| [regex](https://files.pythonhosted.org/packages/75/d4/e1f560ae9e36e8ff69302b67329f859ddb7dd2ec7bab3b17247569f6a460/regex-2027.1.1-cp312-cp312-win_amd64.whl) | 2027.1.1 | Apache-2.0 AND CNRI-Python | Heretic |
| [requests](https://files.pythonhosted.org/packages/a0/f4/c67b0b3f1b9245e8d266f0f112c500d50e5b4e83cb6f3b71b6528104182a/requests-2.34.2-py3-none-any.whl) | 2.34.2 | Apache-2.0 | Heretic |
| [rich](https://files.pythonhosted.org/packages/82/3b/64d4899d73f91ba49a8c18a8ff3f0ea8f1c1d75481760df8c68ef5235bf5/rich-15.0.0-py3-none-any.whl) | 15.0.0 | MIT | Heretic |
| [safetensors](https://files.pythonhosted.org/packages/1b/6d/3fba214c1e5e0f69991677ec3bc17023f0421776975e1de0c682dca475e2/safetensors-0.8.0-cp310-abi3-win_amd64.whl) | 0.8.0 | Apache-2.0 | Heretic |
| [setuptools](https://files.pythonhosted.org/packages/ef/55/6dc6d6bb953bdfc52519a0059592c52b6e3b8ad51cf8256dffceb55b0610/setuptools-84.2.1-py3-none-any.whl) | 84.2.1 | MIT | Heretic |
| [SQLAlchemy](https://files.pythonhosted.org/packages/29/ac/555f1b086d0ad64292e7f92f5747fb1a456eee91b77ad798410e2a868308/sqlalchemy-2.1.10-cp312-cp312-win_amd64.whl) | 2.1.10 | MIT | Heretic |
| [sympy](https://files.pythonhosted.org/packages/a2/09/77d55d46fd61b4a135c444fc97158ef34a095e5681d0a6c10b75bf356191/sympy-1.14.0-py3-none-any.whl) | 1.14.0 | BSD | Heretic, медиа |
| [tokenizers](https://files.pythonhosted.org/packages/b3/46/e33a8c93907b631a99377ef4c5f817ab453d0b34f93529421f42ff559671/tokenizers-0.22.1-cp39-abi3-win_amd64.whl) | 0.22.1 | Apache-2.0 | основа |
| [torch](https://download-r2.pytorch.org/whl/cpu/torch-2.9.1%2Bcpu-cp312-cp312-win_amd64.whl) | 2.9.1+cpu | BSD-3-Clause | Heretic |
| [tqdm](https://files.pythonhosted.org/packages/62/3b/1be88874b4a3ba59026e1eb28bf3a1e9b56641162e86cbfd38baeb3282d9/tqdm-4.70.2-py3-none-any.whl) | 4.70.2 | MPL-2.0 AND MIT | Heretic |
| [transformers](https://files.pythonhosted.org/packages/03/b8/e484ef633af3887baeeb4b6ad12743363af7cce68ae51e938e00aaa0529d/transformers-4.57.6-py3-none-any.whl) | 4.57.6 | Apache 2.0 License | Heretic |
| [typing_extensions](https://files.pythonhosted.org/packages/49/d3/b8441a820a491ddfc024b0b0cf0393375b75ea13866d9c66727e54c2fc80/typing_extensions-4.16.0-py3-none-any.whl) | 4.16.0 | PSF-2.0 | Heretic |
| [typing-inspection](https://files.pythonhosted.org/packages/de/0c/ea2544850a7c135e15033a5c7a8e7211136184b7ae63e2239d557c2b3019/typing_inspection-0.4.5-py3-none-any.whl) | 0.4.5 | MIT | Heretic |
| [tzdata](https://files.pythonhosted.org/packages/0a/66/9a06c2227fedfd4919f0eaaa8b94377d9730882a7e4f95823c9a331ab5e1/tzdata-2026.6-py2.py3-none-any.whl) | 2026.6 | Apache-2.0 | Heretic |
| [urllib3](https://files.pythonhosted.org/packages/2a/6c/4df62db7d535c9b55abf7dfc92f86f15234eb82f7f45ce9ffc2be9f70743/urllib3-2.8.1-py3-none-any.whl) | 2.8.1 | MIT | Heretic |
| [wcwidth](https://files.pythonhosted.org/packages/39/39/df8e82131e299ba24121090fbe23d6f26ddcf47f0b81be2ddb843211c80d/wcwidth-0.9.7-cp310-abi3-win_amd64.whl) | 0.9.7 | MIT | Heretic |
| [xxhash](https://files.pythonhosted.org/packages/4f/15/6b2b57633d88895fb36268445c2858fa7ad6b63df6ceed90dfcf22039b6f/xxhash-4.1.0-cp312-cp312-win_amd64.whl) | 4.1.0 | BSD-2-Clause | Heretic |
| [yarl](https://files.pythonhosted.org/packages/bb/cc/51a7b4abf4ac593b8e7eb3794b28e5a35ae26eed8bc04787628d215af82f/yarl-1.25.1-cp312-cp312-win_amd64.whl) | 1.25.1 | Apache-2.0 | Heretic |

## Закреплённые снимки весов

В [манифесте моделей](../src/engines/sources.json) указаны отдельные файлы и хеши. Размер дан в байтах со всеми файлами выбранного снимка. Успешный запуск отмечен отдельно в [отчёте по дисковому режиму](disk-inference.md) или в [отчёте Heretic](heretic.md).

| Правообладатель и модель | Ревизия | Лицензия | Байт |
| --- | --- | --- | --- |
| [FlameF0X/TinyMoE-100m-2x8-chat-stage1](https://huggingface.co/FlameF0X/TinyMoE-100m-2x8-chat-stage1/tree/6882ed2bc7af58a1dae3049a05daf33e0bde1adf) | `6882ed2bc7af58a1dae3049a05daf33e0bde1adf` | apache-2.0 | 203187825 |
| [HuggingFaceTB/SmolLM2-135M-Instruct](https://huggingface.co/HuggingFaceTB/SmolLM2-135M-Instruct/tree/12fd25f77366fa6b3b4b768ec3050bf629380bac) | `12fd25f77366fa6b3b4b768ec3050bf629380bac` | apache-2.0 | 272437573 |
| [Qwen/Qwen2.5-Coder-0.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-0.5B-Instruct/tree/ea3f2471cf1b1f0db85067f1ef93848e38e88c25) | `ea3f2471cf1b1f0db85067f1ef93848e38e88c25` | apache-2.0 | 999586348 |
| [Qwen/Qwen2.5-Coder-1.5B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct/tree/2e1fd397ee46e1388853d2af2c993145b0f1098a) | `2e1fd397ee46e1388853d2af2c993145b0f1098a` | apache-2.0 | 3098955668 |
| [Qwen/Qwen2.5-Coder-7B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct/tree/c03e6d358207e414f1eca0bb1891e29f1db0e242) | `c03e6d358207e414f1eca0bb1891e29f1db0e242` | apache-2.0 | 15242788143 |
| [Qwen/Qwen2.5-Coder-14B-Instruct](https://huggingface.co/Qwen/Qwen2.5-Coder-14B-Instruct/tree/aedcc2d42b622764e023cf882b6652e646b95671) | `aedcc2d42b622764e023cf882b6652e646b95671` | apache-2.0 | 29551669960 |
| [Qwen/Qwen3-30B-A3B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-30B-A3B-Instruct-2507/tree/0d7cf23991f47feeb3a57ecb4c9cee8ea4a17bfe) | `0d7cf23991f47feeb3a57ecb4c9cee8ea4a17bfe` | apache-2.0 | 61079708647 |

Другие лицензии и источники приведены в описаниях [компонентов дизайна](design-sources.md), [медиамоделей](media-models.md), [речи](speech-models.md), [видео](video-models.md) и [комплектов](model-kits.md). Загрузка или использование конкретного компонента может потребовать отдельного принятия условий его автора.
