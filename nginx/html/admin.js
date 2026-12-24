// Редактор портфолио и отдельная форма создания пользователя.
// Разметка строится только через createElement и textContent: данные из API
// никогда не попадают в страницу как HTML. Лимиты повторяют app/schemas.py,
// но проверка на клиенте лишь подсказка, решает сервер.
(function () {
  "use strict";

  var LOGIN_URL = "/login.html?next=/admin.html";
  var LIMITS = {
    name: 100,
    headline: 200,
    about: 5000,
    label: 80,
    url: 500,
    title: 200,
    description: 2000,
    stackItem: 50,
    slug: 80,
    socials: 20,
    projects: 50,
    stack: 20,
    links: 10,
    timeline: 30,
    skills: 40,
    skill: 50,
    date: 20,
    track: 200,
    login: 32,
    passwordMin: 8,
    passwordMax: 256,
  };
  var MEDIA = /^\/media\/[A-Za-z0-9._-]+$/;
  var COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
  var LOGIN = /^[a-zA-Z0-9_-]{1,32}$/;
  var COLOR_KEYS = ["--bg", "--ink", "--muted", "--line", "--panel", "--signal"];
  var COLOR_NAMES = {
    "--bg": "Фон",
    "--ink": "Текст",
    "--muted": "Второстепенный текст",
    "--line": "Линии",
    "--panel": "Панели",
    "--signal": "Акцент",
  };
  var MODES = [
    ["light", "Светлая"],
    ["dark", "Тёмная"],
  ];
  var SKILL_KINDS = [
    ["language", "Язык"],
    ["framework", "Фреймворк"],
    ["database", "База данных"],
    ["infra", "Инфраструктура"],
    ["tool", "Инструмент"],
  ];
  var KINDS = [
    ["study", "Учёба"],
    ["work", "Работа"],
    ["project", "Проект"],
  ];
  var DETAILS = {
    "invalid about": "Имя обязательно.",
    "invalid text": "Обязательное текстовое поле пустое или в нём не текст.",
    "invalid links": "У каждой ссылки нужны название и адрес http(s)://.",
    "invalid url": "Адрес ссылки должен начинаться с http:// или https://.",
    "invalid timeline": "Таймлайн: проверь начало, название и тип событий.",
    "invalid now_playing": "Плеер: нужно название трека.",
    "invalid media": "Трек и обложка — только /media/<файл>, без папок и «..».",
    "invalid projects": "У каждого проекта нужно название, в стеке не должно быть пустых пунктов.",
    "invalid theme": "Нужны обе темы и все шесть цветов.",
    "invalid color": "Цвет записывается как #rgb или #rrggbb.",
    "invalid user": "Логин и роль — латиница, цифры, _ и -. Пароль от 8 символов. Роль должна существовать.",
    "invalid login": "Логин — латиница, цифры, _ и -, до 32 символов.",
    "invalid skills": "Стек: у каждой технологии нужны название и категория, всего не больше 40.",
    "duplicate skill": "Стек: технологии повторяются (регистр не важен).",
  };

  var checks = new WeakMap();
  var userDirty = false;
  var uid = 0;

  // --- DOM ------------------------------------------------------------------------

  function el(tag, props, children) {
    var node = document.createElement(tag);
    var value;
    Object.keys(props || {}).forEach(function (key) {
      var prop = props[key];
      if (prop == null || prop === false) {
        return;
      }
      if (key === "text") {
        node.textContent = String(prop);
      } else if (key === "className") {
        node.className = prop;
      } else if (key === "value") {
        value = prop;
      } else if (key === "checked" || key === "disabled") {
        node[key] = Boolean(prop);
      } else if (key.slice(0, 2) === "on" && typeof prop === "function") {
        node.addEventListener(key.slice(2), prop);
      } else {
        node.setAttribute(key, prop === true ? "" : String(prop));
      }
    });
    (children || []).forEach(function (child) {
      if (child != null) {
        node.append(child);
      }
    });
    if (value !== undefined) {
      node.value = String(value);
    }
    return node;
  }

  function nextId(prefix) {
    uid += 1;
    return prefix + "-" + uid;
  }

  function str(value) {
    return typeof value === "string" ? value : "";
  }

  function loc(value) {
    if (typeof value === "string") {
      return { ru: value, en: "" };
    }
    var source = value && typeof value === "object" ? value : {};
    return { ru: str(source.ru), en: str(source.en) };
  }

  function trimLoc(value) {
    return { ru: value.ru.trim(), en: value.en.trim() };
  }

  function check(input, fn) {
    checks.set(input, fn);
    input.addEventListener("input", function () {
      input.setCustomValidity("");
      input.removeAttribute("aria-invalid");
    });
    return input;
  }

  function runChecks(form) {
    var inputs = form.querySelectorAll("input, textarea, select");
    for (var i = 0; i < inputs.length; i += 1) {
      var input = inputs[i];
      var fn = checks.get(input);
      var off = input.matches(":disabled");
      var message = fn && !off ? fn(input.value.trim()) || "" : "";
      if (!off && input.required && !input.value.trim() && input.type !== "password") {
        message = "Заполни это поле.";
      }
      input.setCustomValidity(message);
      if (message || (!off && !input.checkValidity())) {
        input.setAttribute("aria-invalid", "true");
      } else {
        input.removeAttribute("aria-invalid");
      }
    }
  }

  // Поле с подписью; значение сразу пишется в obj[key].
  function field(label, obj, key, opts) {
    var o = opts || {};
    var input = el(o.multiline ? "textarea" : "input", {
      type: o.multiline ? null : o.type || "text",
      value: obj[key] == null ? "" : obj[key],
      maxlength: o.max,
      required: o.required,
      placeholder: o.placeholder,
      autocomplete: o.autocomplete || "off",
      spellcheck: o.spellcheck === false ? "false" : null,
      inputmode: o.inputmode,
      rows: o.rows,
      lang: o.lang,
    });
    input.addEventListener("input", function () {
      obj[key] = input.value;
    });
    if (o.check) {
      check(input, o.check);
    }
    var hint = o.hint ? el("span", { className: "field-hint", id: nextId("hint"), text: o.hint }) : null;
    if (hint) {
      input.setAttribute("aria-describedby", hint.id);
    }
    var node = el("label", { className: "field" + (o.wide ? " is-wide" : "") }, [
      el("span", { className: "field-label", text: label }),
      input,
      hint,
    ]);
    if (o.multiline) {
      var count = el("span", { className: "count" });
      function updateCount() { count.textContent = input.value.length + " / " + o.max; }
      input.addEventListener("input", updateCount);
      updateCount();
      node.append(count);
    }
    return { node: node, input: input };
  }

  // Пара полей ru/en для Localized.
  function pair(label, value, opts) {
    var o = opts || {};
    var ru = field(label + " · RU", value, "ru", {
      max: o.max,
      required: o.required,
      multiline: o.multiline,
      rows: o.rows,
      lang: "ru",
    });
    var en = field(label + " · EN", value, "en", {
      max: o.max,
      multiline: o.multiline,
      rows: o.rows,
      lang: "en",
    });
    ru.node.dataset.translation = "ru";
    en.node.dataset.translation = "en";
    en.input.placeholder = "Без перевода показывается русский текст";
    return el("div", { className: "translations" }, [ru.node, en.node]);
  }

  function checkbox(label, obj, key, onChange) {
    var input = el("input", { type: "checkbox", checked: obj[key] });
    input.addEventListener("change", function () {
      obj[key] = input.checked;
      if (onChange) {
        onChange(input.checked);
      }
    });
    return { node: el("label", { className: "check" }, [input, el("span", { text: label })]), input: input };
  }

  function select(label, obj, key, options) {
    var input = el(
      "select",
      { value: obj[key] },
      options.map(function (option) {
        return el("option", { value: option[0], text: option[1] });
      })
    );
    input.addEventListener("change", function () {
      obj[key] = input.value;
    });
    return el("label", { className: "field" }, [el("span", { className: "field-label", text: label }), input]);
  }

  function knownKind(value, options, fallback) {
    return options.some(function (option) {
      return option[0] === value;
    })
      ? value
      : fallback;
  }

  function button(text, opts) {
    var o = opts || {};
    return el("button", {
      type: o.type || "button",
      className: o.className || "btn",
      text: text,
      "aria-label": o.label,
      disabled: o.disabled,
      onclick: o.onclick,
    });
  }

  function setStatus(node, message, kind) {
    node.textContent = message || "";
    node.hidden = !message;
    node.classList.toggle("is-error", kind === "error");
    node.classList.toggle("is-ok", kind === "ok");
  }

  // Список с добавлением, удалением и, по желанию, перестановкой.
  function listEditor(opts) {
    var items = opts.items;
    var collapsed = new WeakSet(opts.collapsible ? items.slice(1) : []);
    var listNode = el("ol", { className: "items" });
    var counter = el("span", { className: "items-count", "aria-live": "polite" });
    var addBtn = button(opts.addLabel, {
      onclick: function () {
        if (items.length >= opts.max) {
          return;
        }
        items.push(opts.create());
        render({ index: items.length - 1, first: true });
      },
    });

    function move(index, delta) {
      var target = index + delta;
      if (target < 0 || target >= items.length) {
        return;
      }
      var item = items.splice(index, 1)[0];
      items.splice(target, 0, item);
      render({ index: target, move: delta < 0 ? "up" : "down" });
    }

    function remove(index) {
      if (!window.confirm("Удалить запись «" + opts.itemLabel(index) + "»?")) return;
      items.splice(index, 1);
      render({ add: true });
    }

    function render(focus) {
      listNode.replaceChildren();
      items.forEach(function (item, index) {
        var name = opts.itemLabel(index);
        var caption = el("legend");
        var titleNode = opts.collapsible ? button("", { className: "fold" }) : caption;
        function syncCaption() {
          var title = item.name || (item.title && (item.title.ru || item.title.en || item.title));
          titleNode.textContent = String(index + 1).padStart(2, "0") + "   " +
            (typeof title === "string" && title.trim() ? title : name);
        }
        syncCaption();
        var tools = el("div", { className: "item-tools" });
        if (opts.movable) {
          tools.append(
            button("↑", {
              label: "Выше: " + name,
              disabled: index === 0,
              onclick: function () {
                move(index, -1);
              },
            }),
            button("↓", {
              label: "Ниже: " + name,
              disabled: index === items.length - 1,
              onclick: function () {
                move(index, 1);
              },
            })
          );
        }
        tools.append(
          button("Удалить", {
            label: "Удалить: " + name,
            className: "btn is-danger",
            onclick: function () {
              remove(index);
            },
          })
        );
        var body = el("div", { className: "item-body" }, opts.renderItem(item, index));
        body.addEventListener("input", syncCaption);
        if (opts.collapsible) {
          caption.append(titleNode);
          function fold(hide) {
            body.hidden = hide;
            titleNode.setAttribute("aria-expanded", String(!hide));
            if (hide) collapsed.add(item);
            else collapsed.delete(item);
          }
          fold(collapsed.has(item));
          titleNode.addEventListener("click", () => fold(!body.hidden));
        }
        listNode.append(
          el("li", { className: "item" }, [
            el("fieldset", null, [caption, tools, body]),
          ])
        );
      });
      addBtn.disabled = items.length >= opts.max;
      counter.textContent = items.length + " из " + opts.max;
      if (focus) {
        if (opts.onChange) {
          opts.onChange();
        }
        var li = focus.index != null ? listNode.children[focus.index] : null;
        var target = null;
        if (li && focus.first) {
          target = li.querySelector("input, textarea, select");
        } else if (li && focus.move) {
          var moves = li.querySelectorAll(":scope > fieldset > .item-tools button");
          target = focus.move === "up" ? moves[0] : moves[1];
          if (target && target.disabled) {
            target = focus.move === "up" ? moves[1] : moves[0];
          }
        } else if (focus.add) {
          target = addBtn.disabled ? null : addBtn;
        }
        if (target) {
          target.focus();
        }
      }
    }

    render(null);
    return el("div", { className: "list" }, [
      listNode,
      el("div", { className: "list-foot" }, [addBtn, counter]),
    ]);
  }

  // --- Проверки --------------------------------------------------------------------

  function checkUrl(value) {
    if (!value) {
      return "Нужен адрес.";
    }
    if (value.length > LIMITS.url) {
      return "Адрес длиннее " + LIMITS.url + " символов.";
    }
    var scheme = value.split(":", 1)[0].toLowerCase();
    var parsed = null;
    try {
      parsed = new URL(value);
    } catch (err) {
      parsed = null;
    }
    if (!parsed || (scheme !== "http" && scheme !== "https") || !parsed.hostname) {
      return "Адрес должен начинаться с http:// или https://.";
    }
    return "";
  }

  function checkMedia(required) {
    return function (value) {
      if (!value) {
        return required ? "Нужен путь к файлу." : "";
      }
      var name = value.slice("/media/".length);
      if (!MEDIA.test(value) || value.indexOf("..") >= 0 || !name.replace(/\./g, "")) {
        return "Только /media/<файл>: латиница, цифры, точка, _ и -, без папок и «..».";
      }
      return "";
    };
  }

  function checkStack(value) {
    var parts = splitStack(value);
    if (parts.length > LIMITS.stack) {
      return "В стеке не больше " + LIMITS.stack + " пунктов.";
    }
    for (var i = 0; i < parts.length; i += 1) {
      if (parts[i].length > LIMITS.stackItem) {
        return "Пункт стека длиннее " + LIMITS.stackItem + " символов: " + parts[i].slice(0, 20) + "…";
      }
    }
    return "";
  }

  function splitStack(value) {
    return value
      .split(",")
      .map(function (part) {
        return part.trim();
      })
      .filter(Boolean);
  }

  function checkColor(value) {
    return COLOR.test(value) ? "" : "Цвет как #rgb или #rrggbb.";
  }

  function checkLogin(value) {
    return LOGIN.test(value) ? "" : "Латиница, цифры, _ и -, от 1 до 32 символов.";
  }

  // --- Сеть ------------------------------------------------------------------------

  async function api(method, path, body) {
    var init = { method: method, cache: "no-store", credentials: "same-origin", headers: {} };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    var response;
    try {
      response = await fetch("/api" + path, init);
    } catch (err) {
      return { status: 0, data: null };
    }
    var data = null;
    try {
      data = await response.json();
    } catch (err) {
      data = null;
    }
    return { status: response.status, data: data };
  }

  function errorText(result) {
    var detail = result.data && typeof result.data.detail === "string" ? result.data.detail : "";
    switch (result.status) {
      case 0:
        return "Нет связи с API. Проверь сеть и попробуй ещё раз.";
      case 400:
        return "Сервер не смог разобрать запрос.";
      case 401:
        return "Сессия закончилась. Войди снова и повтори действие.";
      case 403:
        return "Нет прав на это действие, или запрос ушёл не с адреса сайта.";
      case 409:
        return "Пользователь с таким логином уже есть.";
      case 413:
        return "Слишком много данных за раз.";
      case 422:
        return (
          "Сервер не принял данные. " +
          (Object.prototype.hasOwnProperty.call(DETAILS, detail) ? DETAILS[detail] : "Проверь поля формы.")
        );
      case 429:
        return "Слишком много попыток. Подожди минуту.";
      default:
        return "Ошибка сервера (" + result.status + "). Попробуй позже.";
    }
  }

  // Пользователи создаются отдельно от публикации страницы.
  function sectionForm(opts) {
    var status = el("p", { className: "form-status", "aria-live": "polite", hidden: true });
    var submit = button(opts.submitLabel || "Сохранить", { type: "submit", className: "btn is-primary" });
    var form = el("form", { className: "admin-form", novalidate: true, "aria-label": opts.label });
    form.append(
      el("div", { className: "form-fields" }, opts.fields),
      el("div", { className: "form-actions" }, [submit, status])
    );
    form.addEventListener("input", function () {
      userDirty = true;
    });
    form.addEventListener("change", function () {
      userDirty = true;
    });
    form.addEventListener("submit", async function (event) {
      event.preventDefault();
      runChecks(form);
      if (!form.checkValidity()) {
        setStatus(status, "Проверь отмеченные поля.", "error");
        form.reportValidity();
        return;
      }
      var payload = opts.collect();
      if (!window.confirm(opts.confirm)) {
        return;
      }
      submit.disabled = true;
      form.querySelector(".form-fields").inert = true;
      setStatus(status, "Сохраняю…");
      var result = await api(opts.method, opts.path, payload);
      submit.disabled = false;
      form.querySelector(".form-fields").inert = false;
      // Для формы пользователя: пароль уходит один раз и в DOM не остаётся.
      if (opts.after) {
        opts.after();
      }
      if (result.status === 200 || result.status === 201) {
        userDirty = false;
        var message = opts.done(result.data);
        setStatus(status, message || "Сохранено.", "ok");
        return;
      }
      setStatus(status, errorText(result), "error");
      if (result.status === 401) {
        fail(errorText(result), result.status);
      }
    });
    return { form: form, status: status };
  }

  function mount(sectionId, node) {
    var slot = document.querySelector("#" + sectionId + " [data-slot]");
    slot.replaceChildren(node);
  }

  // --- О себе ----------------------------------------------------------------------

  function renderMe(data) {
    var source = data && typeof data === "object" ? data : {};
    var playing = source.now_playing && typeof source.now_playing === "object" ? source.now_playing : null;
    var model = {
      name: str(source.name),
      headline: loc(source.headline),
      about: loc(source.about),
      socials: (Array.isArray(source.socials) ? source.socials : []).map(function (item) {
        return { name: str(item && item.name), url: str(item && item.url) };
      }),
      timeline: (Array.isArray(source.timeline) ? source.timeline : []).map(function (item) {
        var event = item && typeof item === "object" ? item : {};
        return {
          start: str(event.start),
          end: str(event.end),
          present: event.end == null || event.end === "",
          title: loc(event.title),
          place: loc(event.place),
          kind: knownKind(event.kind, KINDS, "study"),
        };
      }),
      skills: (Array.isArray(source.skills) ? source.skills : []).map(function (item) {
        return {
          name: str(item && item.name),
          kind: knownKind(item && item.kind, SKILL_KINDS, "tool"),
        };
      }),
      playing: {
        on: Boolean(playing),
        title: str(playing && playing.title),
        artist: str(playing && playing.artist),
        src: str(playing && playing.src),
        cover: str(playing && playing.cover),
      },
    };

    var socials = listEditor({
      items: model.socials,
      max: LIMITS.socials,
      addLabel: "Добавить ссылку",
      itemLabel: function (index) {
        return "Ссылка " + (index + 1);
      },
      create: function () {
        return { name: "", url: "https://" };
      },
      movable: true,
      onChange: changed,
      renderItem: function (item) {
        return [
          field("Название", item, "name", { max: LIMITS.label, required: true }).node,
          field("Адрес", item, "url", {
            type: "url",
            max: LIMITS.url,
            required: true,
            spellcheck: false,
            check: checkUrl,
          }).node,
        ];
      },
    });

    var timeline = listEditor({
      items: model.timeline,
      collapsible: true,
      max: LIMITS.timeline,
      addLabel: "Добавить событие",
      itemLabel: function (index) {
        return "Событие " + (index + 1);
      },
      create: function () {
        return {
          start: String(new Date().getFullYear()),
          end: "",
          present: true,
          title: { ru: "", en: "" },
          place: { ru: "", en: "" },
          kind: "project",
        };
      },
      movable: true,
      onChange: changed,
      renderItem: function (item) {
        var end = field("Конец", item, "end", {
          max: LIMITS.date,
          hint: "Год или год-месяц.",
        });
        // У отключённого поля подсказка «2027» читалась бы как дата конца.
        function setPresent(on) {
          end.input.disabled = on;
          end.input.required = !on;
          end.input.placeholder = on ? "" : "2027";
        }
        setPresent(item.present);
        var present = checkbox("По сей день", item, "present", function (on) {
          setPresent(on);
          end.input.setCustomValidity("");
          end.input.removeAttribute("aria-invalid");
        });
        return [
          el("div", { className: "pair is-dates" }, [
            field("Начало", item, "start", {
              max: LIMITS.date,
              required: true,
              placeholder: "2023",
              hint: "Год или год-месяц.",
            }).node,
            el("div", { className: "field" }, [end.node, present.node]),
          ]),
          pair("Название", item.title, { max: LIMITS.title, required: true }),
          pair("Место", item.place, { max: LIMITS.title }),
          select("Тип", item, "kind", KINDS),
        ];
      },
    });

    // Повторы ищем без учёта регистра, как сервер.
    function checkSkillName(value) {
      var key = value.toLowerCase();
      var count = model.skills.filter(function (skill) {
        return skill.name.trim().toLowerCase() === key;
      }).length;
      return count > 1 ? "«" + value + "» уже есть в стеке." : "";
    }

    var skills = listEditor({
      items: model.skills,
      max: LIMITS.skills,
      addLabel: "Добавить технологию",
      itemLabel: function (index) {
        return "Технология " + (index + 1);
      },
      create: function () {
        return { name: "", kind: "tool" };
      },
      movable: true,
      onChange: changed,
      renderItem: function (item) {
        return [
          el("div", { className: "pair is-skill" }, [
            field("Название", item, "name", {
              max: LIMITS.skill,
              required: true,
              spellcheck: false,
              check: checkSkillName,
            }).node,
            select("Категория", item, "kind", SKILL_KINDS),
          ]),
        ];
      },
    });

    var player = el("fieldset", { className: "player-fields", disabled: !model.playing.on }, [
      el("legend", { className: "visually-hidden", text: "Трек" }),
      el("div", { className: "pair" }, [
        field("Название трека", model.playing, "title", { max: LIMITS.track, required: true }).node,
        field("Исполнитель", model.playing, "artist", { max: LIMITS.track }).node,
      ]),
      el("div", { className: "pair" }, [
        field("Файл трека", model.playing, "src", {
          max: LIMITS.url,
          required: true,
          placeholder: "/media/track.mp3",
          spellcheck: false,
          check: checkMedia(true),
          hint: "Только /media/<файл>.",
        }).node,
        field("Обложка", model.playing, "cover", {
          max: LIMITS.url,
          placeholder: "/media/cover.webp",
          spellcheck: false,
          check: checkMedia(false),
          hint: "Необязательно. Только /media/<файл>.",
        }).node,
      ]),
    ]);
    var playerToggle = checkbox("Показывать плеер на главной", model.playing, "on", function (on) {
      player.disabled = !on;
    });

    mountPanel("profile", [
      field("Имя", model, "name", { max: LIMITS.name, required: true }).node,
      pair("Подзаголовок", model.headline, { max: LIMITS.headline }),
      pair("О себе", model.about, { max: LIMITS.about, multiline: true, rows: 7 }),
    ]);
    mountPanel("socials", [socials]);
    mountPanel("timeline", [timeline]);
    mountPanel("skills", [skills]);
    mountPanel("player", [playerToggle.node, player]);
    return function () {
      return {
        name: model.name.trim(),
        headline: trimLoc(model.headline),
        about: trimLoc(model.about),
        socials: model.socials.map(function (item) {
          return { name: item.name.trim(), url: item.url.trim() };
        }),
        skills: model.skills.map(function (item) {
          return { name: item.name.trim(), kind: item.kind };
        }),
        timeline: model.timeline.map(function (item) {
          return {
            start: item.start.trim(),
            end: item.present ? null : item.end.trim() || null,
            title: trimLoc(item.title),
            place: trimLoc(item.place),
            kind: item.kind,
          };
        }),
        now_playing: model.playing.on
          ? {
              title: model.playing.title.trim(),
              artist: model.playing.artist.trim(),
              src: model.playing.src.trim(),
              cover: model.playing.cover.trim() || null,
            }
          : null,
      };
    };
  }

  // --- Проекты ---------------------------------------------------------------------

  function renderProjects(data) {
    var list = data && Array.isArray(data.projects) ? data.projects : [];
    var model = list.map(function (raw) {
      var item = raw && typeof raw === "object" ? raw : {};
      return {
        slug: str(item.slug),
        title: str(item.title),
        description: loc(item.description),
        originalStack: item.stack,
        stack: (Array.isArray(item.stack) ? item.stack : []).filter(function (part) {
          return typeof part === "string";
        }).join(", "),
        links: (Array.isArray(item.links) ? item.links : []).map(function (link) {
          return { name: str(link && link.name), url: str(link && link.url) };
        }),
      };
    });

    var projects = listEditor({
      items: model,
      collapsible: true,
      max: LIMITS.projects,
      addLabel: "Добавить проект",
      itemLabel: function (index) {
        return "Проект " + (index + 1);
      },
      create: function () {
        return { slug: "", title: "", description: { ru: "", en: "" }, stack: "", links: [] };
      },
      movable: true,
      onChange: changed,
      renderItem: function (item) {
        var links = listEditor({
          items: item.links,
          max: LIMITS.links,
          addLabel: "Добавить ссылку",
          itemLabel: function (index) {
            return "Ссылка " + (index + 1);
          },
          create: function () {
            return { name: "", url: "https://" };
          },
          movable: true,
          onChange: changed,
          renderItem: function (link) {
            return [
              field("Название", link, "name", { max: LIMITS.label, required: true }).node,
              field("Адрес", link, "url", {
                type: "url",
                max: LIMITS.url,
                required: true,
                spellcheck: false,
                check: checkUrl,
              }).node,
            ];
          },
        });
        return [
          el("div", { className: "pair" }, [
            field("Название", item, "title", { max: LIMITS.title, required: true }).node,
            field("Slug", item, "slug", {
              max: LIMITS.slug,
              spellcheck: false,
              hint: "Пусто — возьмётся название.",
            }).node,
          ]),
          pair("Описание", item.description, { max: LIMITS.description, multiline: true, rows: 4 }),
          field("Стек", item, "stack", {
            max: (LIMITS.stackItem + 2) * LIMITS.stack,
            spellcheck: false,
            check: (value) => item.originalStack?.join(", ") === value ? "" : checkStack(value),
            hint: "Через запятую: FastAPI, nginx, Postgres.",
            wide: true,
          }).node,
          el("div", { className: "sublist" }, [el("h4", { text: "Ссылки" }), links]),
        ];
      },
    });

    mountPanel("projects", [projects]);
    return function () {
      return {
        projects: model.map(function (item) {
          return {
            slug: item.slug.trim(),
            title: item.title.trim(),
            description: trimLoc(item.description),
            stack: item.originalStack?.join(", ") === item.stack
              ? item.originalStack : splitStack(item.stack),
            links: item.links.map(function (link) {
              return { name: link.name.trim(), url: link.url.trim() };
            }),
          };
        }),
      };
    };
  }

  // --- Тема ------------------------------------------------------------------------

  function longHex(value) {
    var v = value.toLowerCase();
    if (/^#[0-9a-f]{3}$/.test(v)) {
      return "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    }
    return /^#[0-9a-f]{6}$/.test(v) ? v : "#000000";
  }

  function renderTheme(data) {
    var source = data && typeof data === "object" ? data : {};
    var model = {};
    MODES.forEach(function (mode) {
      var block = source[mode[0]];
      var colors = block && typeof block === "object" && block.colors ? block.colors : {};
      model[mode[0]] = { colors: {} };
      COLOR_KEYS.forEach(function (key) {
        var value = typeof colors[key] === "string" && COLOR.test(colors[key]) ? colors[key] : "#000000";
        model[mode[0]].colors[key] = value.toLowerCase();
      });
    });

    var columns = MODES.map(function (mode) {
      var colors = model[mode[0]].colors;
      var rows = COLOR_KEYS.map(function (key) {
        var labelId = nextId("color");
        var picker = el("input", {
          type: "color",
          value: longHex(colors[key]),
          "aria-labelledby": labelId,
        });
        var text = check(
          el("input", {
            type: "text",
            value: colors[key],
            maxlength: 7,
            spellcheck: "false",
            autocomplete: "off",
            "aria-labelledby": labelId,
            required: true,
          }),
          checkColor
        );
        picker.addEventListener("input", function () {
          colors[key] = picker.value.toLowerCase();
          text.value = colors[key];
          text.setCustomValidity("");
          text.removeAttribute("aria-invalid");
        });
        text.addEventListener("input", function () {
          colors[key] = text.value.trim().toLowerCase();
          if (COLOR.test(colors[key])) {
            picker.value = longHex(colors[key]);
          }
        });
        return el("div", { className: "color-row" }, [
          el("span", { className: "field-label", id: labelId, text: COLOR_NAMES[key] }),
          picker,
          text,
        ]);
      });

      return el("fieldset", { className: "theme-col" }, [el("legend", { text: mode[1] })].concat(rows));
    });

    mountPanel("theme", columns);
    return function () { return model; };
  }

  // --- Пользователи ----------------------------------------------------------------

  function renderUsers() {
    var model = { login: "", password: "", role: "admin" };
    var login = field("Логин", model, "login", {
      max: LIMITS.login,
      required: true,
      spellcheck: false,
      autocomplete: "off",
      check: checkLogin,
      hint: "Латиница, цифры, _ и -.",
    });
    var password = field("Пароль", model, "password", {
      type: "password",
      max: LIMITS.passwordMax,
      required: true,
      autocomplete: "new-password",
      check: function (value) {
        return value.length < LIMITS.passwordMin ? "Пароль от " + LIMITS.passwordMin + " символов." : "";
      },
      hint: "От " + LIMITS.passwordMin + " символов. После отправки поле очищается.",
    });
    password.input.minLength = LIMITS.passwordMin;
    var role = field("Роль", model, "role", {
      max: LIMITS.login,
      required: true,
      spellcheck: false,
      check: checkLogin,
      hint: "Роль должна уже существовать, например admin.",
    });

    function forgetPassword() {
      model.password = "";
      password.input.value = "";
    }

    var section = sectionForm({
      key: "users",
      label: "Новый пользователь",
      method: "POST",
      path: "/users",
      submitLabel: "Создать",
      confirm: "Создать пользователя?",
      fields: [el("div", { className: "group is-narrow" }, [login.node, password.node, role.node])],
      collect: function () {
        // Пароль идёт в тело как есть: пробелы по краям — часть пароля.
        return { login: model.login.trim(), password: password.input.value, role: model.role.trim() };
      },
      after: forgetPassword,
      done: function (created) {
        model.login = "";
        login.input.value = "";
        var who = created && typeof created.login === "string" ? created.login : "";
        var as = created && typeof created.role === "string" ? created.role : "";
        return "Создан пользователь " + who + " с ролью " + as + ".";
      },
    });
    mount("users-section", section.form);
  }

  // --- Навигация и публикация ------------------------------------------------------

  const $ = (selector) => document.querySelector(selector);
  const fields = $("#fields");
  const frame = $("#preview iframe");
  const publish = $("#publish");
  const discard = $("#discard");
  const endpoint = "/admin/content";
  const sections = [
    ["profile", "Профиль", "Имя общее для двух языков. Подзаголовок и текст о себе можно перевести.", "user"],
    ["projects", "Проекты", "Первый проект будет главным. Стрелки меняют порядок на сайте.", "box"],
    ["socials", "Ссылки", "Где с тобой связаться и посмотреть твои работы.", "link"],
    ["timeline", "Опыт", "Учёба, работа и проекты в порядке показа на сайте.", "time"],
    ["skills", "Стек", "Если список пуст, технологии берутся из проектов.", "code"],
    ["player", "Плеер", "Укажи пути к файлам из папки media на сайте.", "music"],
    ["theme", "Палитра", "Выбери цвет или введи HEX. Переключатель над страницей меняет тему просмотра.", "palette"],
    ["users", "Доступ", "Создание пользователя с существующей ролью действует сразу.", "lock"],
  ];
  const icons = {
    user: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0",
    box: "M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M8 4.3l9 5",
    link: "M10 14l4-4M8 10l-3 3a4.25 4.25 0 0 0 6 6l3-3M10 8l3-3a4.25 4.25 0 0 1 6 6l-3 3",
    time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
    code: "M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16",
    music: "M9 17V5l11-2v12M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    palette: "M12 21a9 9 0 1 1 9-9q0 3-4 3h-2q-2 0-1 3t-2 3M7 11h1M10 7h1M15 8h1",
    lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
    moon: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
    exit: "M10 4H4v16h6M10 12h11m-5-5 5 5-5 5",
    eye: "M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    undo: "M4 4v7h7M4 11a8 8 0 1 1 2 8",
    upload: "M12 16V3m-6 6 6-6 6 6M4 16v5h16v-5",
    desktop: "M2 4h20v13H2zM12 17v4M8 21h8",
    phone: "M6 2h12v20H6zM11 18h2",
    expand: "M4 9V4h5M15 4h5v5M4 15v5h5M15 20h5v-5",
    close: "M6 6l12 12M6 18 18 6",
  };
  function addIcon(node) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    path.setAttribute("d", icons[node.dataset.icon]);
    svg.append(path);
    node.prepend(svg);
  }

  let saved, readMe, readProjects, readTheme, active, available;
  let lang = "ru";
  let mode = window.aboutmeTheme.get();
  let phone = matchMedia("(max-width: 690px)").matches;
  let checking = false;
  let projectIndex = 0;
  let pending = false;
  let ready = false;
  let previewTimer;
  const edits = new Set();

  function mountPanel(key, nodes) {
    fields.append(el("div", { className: "group", "data-panel": key, hidden: true }, nodes));
  }

  function build(content) {
    saved = content;
    projectIndex = 0;
    fields.replaceChildren();
    readMe = readProjects = readTheme = null;
    if (available.has("profile")) readMe = renderMe(saved.about);
    if (available.has("projects")) readProjects = renderProjects(saved.projects);
    if (available.has("theme")) readTheme = renderTheme(saved.theme);
    changed();
  }

  function draft() {
    return {
      about: readMe ? readMe() : saved.about,
      projects: readProjects ? readProjects() : saved.projects,
      theme: readTheme ? readTheme() : saved.theme,
      revision: saved.revision,
    };
  }

  // JSONB может вернуть ключи объектов в другом порядке.
  const stable = (_, value) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value;

  function changed() {
    const next = draft();
    if (projectIndex >= next.projects.projects.length) projectIndex = 0;
    if (checking) {
      runChecks(fields);
      if (!fields.querySelector("input:invalid, textarea:invalid, select:invalid")) fail("");
    }
    edits.clear();
    for (const [key, node] of available) {
      if (key === "users") continue;
      const part = (data) => {
        if (key === "profile") return [data.about.name, data.about.headline, data.about.about];
        if (key === "projects" || key === "theme") return data[key];
        return data.about[key === "player" ? "now_playing" : key];
      };
      const dirty = JSON.stringify(part(next), stable) !== JSON.stringify(part(saved), stable);
      if (dirty) edits.add(key);
      node.classList.toggle("edited", dirty);
    }
    publish.disabled = discard.disabled = pending || !edits.size;
    $("#state").textContent = edits.size ? "Есть правки" : "На сайте";
    $("#state").classList.toggle("modified", !!edits.size);
    clearTimeout(previewTimer);
    previewTimer = setTimeout(sendPreview, 100);
  }

  function sendPreview() {
    if (!ready || !saved || !active || active === "users") return;
    const { about, projects, theme } = draft();
    frame.contentWindow.postMessage({
      type: "portfolio-preview", about, projects, theme, lang, mode, section: active, projectIndex,
    }, location.origin);
  }

  function fit() {
    const canvas = $(".canvas");
    if (!canvas.clientWidth) return;
    const width = phone ? 390 : 1120;
    const scale = Math.min(1, canvas.clientWidth / width);
    frame.style.width = width + "px";
    frame.style.height = Math.min(phone ? 844 : Infinity, canvas.clientHeight / scale) + "px";
    frame.style.transform = "scale(" + scale + ")";
  }

  function setMode(value) {
    mode = value;
    $("#mode").setAttribute("aria-pressed", String(mode === "dark"));
    sendPreview();
  }

  function selectLanguage(value) {
    lang = value;
    fields.dataset.lang = lang;
    document.querySelectorAll("[data-lang][aria-pressed]").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.lang === lang));
    });
    sendPreview();
  }

  function show(key) {
    if (!available.has(key)) return;
    active = key;
    for (const [id, btn] of available) {
      if (id === key) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    }
    const [, title, help] = sections.find(([id]) => id === key);
    $("#heading").textContent = title;
    $("#help").textContent = help;
    fields.querySelectorAll("[data-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.panel !== key;
    });
    $("#users-section").hidden = key !== "users";
    $("#languages").hidden = $("#show-preview").hidden = key === "users";
    $("#preview").hidden = key === "users";
    $("#main").scrollTop = 0;
    available.get(key).scrollIntoView({ block: "nearest", inline: "nearest" });
    sendPreview();
  }

  function fail(message, code) {
    checking = code === "validation";
    $("#notice").hidden = !message;
    $("#status").textContent = message;
    $("#login-again").hidden = code !== 401;
    $("#reload").hidden = code !== 409 && !!saved;
    $("#export").hidden = checking || !edits.size;
    if (code === 401) {
      ready = false;
      frame.removeAttribute("src");
    }
  }

  function validate() {
    runChecks(fields);
    const invalid = fields.querySelector("input:invalid, textarea:invalid, select:invalid");
    if (!invalid) return true;
    const translation = invalid.closest("[data-translation]");
    if (translation) selectLanguage(translation.dataset.translation);
    show(invalid.closest("[data-panel]").dataset.panel);
    expand(false);
    const closed = invalid.closest(".item-body[hidden]");
    if (closed) closed.parentElement.querySelector(".fold").click();
    invalid.focus();
    invalid.reportValidity();
    fail("Проверь отмеченные поля в разделе «" + $("#heading").textContent + "».", "validation");
    return false;
  }

  async function save() {
    if (publish.disabled || !validate()) return;
    pending = fields.inert = true;
    publish.disabled = discard.disabled = $("#logout").disabled = true;
    $("#state").textContent = "Публикую…";
    fail("");
    const result = await api("PUT", endpoint, draft());
    pending = fields.inert = $("#logout").disabled = false;
    if (result.status === 200 && result.data) {
      build(result.data);
      show(active);
      $("#state").textContent = "Опубликовано";
      if (!frame.hasAttribute("src")) frame.src = "/?preview=1";
      return;
    }
    changed();
    if (result.status === 409) {
      fail("Страница уже изменилась. Скачай свои правки перед загрузкой новой версии.", 409);
      return;
    }
    const detail = result.data?.detail;
    if (result.status === 422 && detail?.section) {
      const key = detail.section === "about" ? "profile" : detail.section;
      show(key);
      fail(DETAILS[detail.message] || "Проверь поля раздела.");
      return;
    }
    fail(errorText(result), result.status);
  }

  function expand(on) {
    document.body.classList.toggle("expanded", on);
    if (on) $("#close").focus();
    else if ($("#preview").contains(document.activeElement)) {
      ($("#show-preview").offsetWidth ? $("#show-preview") : $("#expand")).focus();
    }
  }

  function setupPreview() {
    frame.addEventListener("load", () => {
      ready = frame.hasAttribute("src") &&
        frame.contentWindow.location.href === location.origin + "/?preview=1";
      sendPreview();
    });
    frame.src = "/?preview=1";
    new ResizeObserver(fit).observe($(".canvas"));
    $("#mode").onclick = () => setMode(mode === "light" ? "dark" : "light");
    setMode(mode);
    for (const id of ["phone", "desktop"]) {
      $("#" + id).onclick = () => {
        phone = id === "phone";
        $("#phone").setAttribute("aria-pressed", String(phone));
        $("#desktop").setAttribute("aria-pressed", String(!phone));
        fit();
      };
    }
    $("#show-preview").onclick = $("#expand").onclick = () => expand(true);
    $("#close").onclick = () => expand(false);
    $("#languages").querySelectorAll("button").forEach((btn) => {
      btn.onclick = () => selectLanguage(btn.dataset.lang);
    });
    if (phone) $("#phone").click();
    selectLanguage(lang);
  }

  function unsaved() {
    return edits.size || userDirty || pending;
  }

  async function main() {
    $("#reload").onclick = () => location.reload();
    const session = await api("GET", "/session");
    if (session.status === 401) {
      window.location.replace(LOGIN_URL);
      return;
    }
    if (session.status !== 200 || !session.data) {
      $("#state").textContent = "Нет доступа";
      fail(errorText(session), session.status);
      return;
    }
    $("#whoami").textContent = session.data.login;
    $("#logout").onclick = async function () {
      if (unsaved() && !window.confirm("Выйти и потерять несохранённые изменения?")) return;
      this.disabled = true;
      const result = await api("POST", "/logout");
      this.disabled = false;
      if (result.status === 200 || result.status === 401) {
        edits.clear();
        userDirty = false;
        frame.removeAttribute("src");
        location.replace("/");
      } else fail(errorText(result));
    };

    available = new Map();
    for (const [key, title, , icon] of sections) {
      const resource = ["projects", "theme", "users"].includes(key) ? key : "me";
      if (!session.data.resources.includes(resource)) continue;
      const btn = el("button", {
        text: title, "data-icon": icon, "data-key": key, onclick: () => show(key),
      });
      available.set(key, btn);
      $("#admin-nav").append(btn);
    }
    document.querySelectorAll("[data-icon]").forEach(addIcon);
    if (available.has("users")) renderUsers();
    const canEdit = [...available.keys()].some((key) => key !== "users");
    $("#state").textContent = "";
    $(".workspace").hidden = false;
    if (!available.size) {
      fail("У этой роли нет разделов для правки.");
      return;
    }
    if (canEdit) {
      const result = await api("GET", endpoint);
      if (result.status !== 200 || !result.data) {
        fail(errorText(result), result.status);
        if (available.has("users")) show("users");
        return;
      }
      build(result.data);
      setupPreview();
      publish.hidden = discard.hidden = false;
      publish.onclick = save;
      discard.onclick = () => {
        if (!window.confirm("Отменить все правки страницы с последней публикации?")) return;
        build(saved);
        show(active);
        fail("");
      };
      $("#export").onclick = () => {
        const file = new Blob([JSON.stringify(draft(), null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(file);
        el("a", { href: url, download: "portfolio-draft.json" }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
      fields.addEventListener("input", changed);
      fields.addEventListener("change", changed);
      fields.addEventListener("focusin", (event) => {
        const project = event.target.closest('[data-panel="projects"] > .list > .items > li');
        if (project) {
          const index = Array.from(project.parentElement.children).indexOf(project);
          if (index !== projectIndex) {
            projectIndex = index;
            sendPreview();
          }
        }
        const column = event.target.closest(".theme-col");
        if (column) setMode(column === fields.querySelector(".theme-col") ? "light" : "dark");
      });
    }
    show(available.keys().next().value);
  }

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") expand(false);
  });
  window.addEventListener("beforeunload", (event) => {
    if (unsaved()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  main().catch((err) => {
    fail("Редактор не загрузился. Обнови страницу.");
    console.error(err);
  });
})();
