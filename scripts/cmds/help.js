module.exports = {
  config: {
    name: "help",
    version: "3.0",
    author: "Ariyan",
    role: 0,
    countDown: 5,
    aliases: ["h", "menu", "commands"],
    description: {
      en: "Show all available commands or details for one"
    },
    category: "Info",
    guide: {
      en: "{pn}help [command | category | page]"
    }
  },

  onStart: async function ({ message, args, event, role }) {
    const { getPrefix } = global.utils;
    const { commands, aliases } = global.GoatBot;
    const prefix = getPrefix(event.threadID);
    const query = (args[0] || "").toLowerCase();

    if (query) {
      let cmd = null;
      if (commands.has(query)) {
        cmd = commands.get(query);
      } else if (aliases.has(query)) {
        cmd = commands.get(aliases.get(query));
      }

      if (cmd) return message.reply(renderCommandInfo(cmd.config, prefix));

      // A category name shows just that category; a number shows one
      // page of the flat command list. Anything else is "not found".
      const byCategory = groupCommands(commands, role);
      if (byCategory[query]) return message.reply(renderCategory(query, byCategory[query], prefix));
      if (/^\d+$/.test(query)) return message.reply(renderPage(Number(query), commands, role, prefix));
      return message.reply(`❌ Command "${query}" not found.`);
    }

    return message.reply(renderAll(commands, role, prefix));
  }
};

function cleanCategoryName(text) {
  if (!text) return "others";
  return String(text)
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase() || "others";
}

function groupCommands(commands, role) {
  const byCategory = {};
  for (const [, c] of commands) {
    if (c.config.role > role) continue;
    const category = cleanCategoryName(c.config.category);
    (byCategory[category] = byCategory[category] || []).push(c.config.name);
  }
  for (const names of Object.values(byCategory)) names.sort();
  return byCategory;
}

function renderCommandInfo(cfg, prefix) {
  const desc = typeof cfg.description === "string" ? cfg.description
    : cfg.description?.en || cfg.shortDescription || cfg.longDescription || "—";
  const usage = typeof cfg.guide?.en === "string" ? cfg.guide.en.replace(/\{pn\}/g, prefix + cfg.name) : `${prefix}${cfg.name}`;
  const aliasesList = cfg.aliases && cfg.aliases.length ? cfg.aliases.map(a => `${prefix}${a}`).join(", ") : "None";
  const roleName = cfg.role === 0 ? "All" : cfg.role === 1 ? "Admin" : "Owner";

  return [
    "☠️ 𝗖𝗢𝗠𝗠𝗔𝗡𝗗 𝗜𝗡𝗙𝗢 ☠️",
    "",
    `➥ Name: ${cfg.name}`,
    `➥ Category: ${cfg.category || "Uncategorized"}`,
    `➥ Description: ${desc}`,
    `➥ Aliases: ${aliasesList}`,
    `➥ Usage: ${usage}`,
    `➥ Permission: ${roleName}`,
    `➥ Cooldown: ${cfg.countDown || 1}s`,
    `➥ Author: ${cfg.author || "—"}`,
    `➥ Version: ${cfg.version || "1.0"}`
  ].join("\n");
}

function renderAll(commands, role, prefix) {
  const byCategory = groupCommands(commands, role);
  const totalCommands = Object.values(byCategory).flat().length;
  const lines = [`━━━☠️ TSUKYO AI ☠️━━━`];
  for (const category of Object.keys(byCategory).sort()) {
    lines.push(`\n╭──『 ${category.toUpperCase()} 』`);
    const names = byCategory[category];
    lines.push(names.map((name, index) => `${index === 0 ? "➥" : " "}× ${prefix}${name}`).join("  "));
    lines.push("╰────────────◊");
  }
  lines.push(`\n➥ Total: ${totalCommands} commands • ${Object.keys(byCategory).length} categories`);
  lines.push(`➥ Use: ${prefix}help [command] for details`);
  lines.push(`➥ Use: ${prefix}help [category] for one category, ${prefix}help [page] for a page`);
  return lines.join("\n");
}

function renderCategory(category, names, prefix) {
  const lines = [
    `━━━☠️ TSUKYO AI — ${category.toUpperCase()} ☠️━━━`,
    "",
    names.map(name => `➥× ${prefix}${name}`).join("\n"),
    "",
    `➥ Use: ${prefix}help [command] for details`
  ];
  return lines.join("\n");
}

const PAGE_SIZE = 10;

function renderPage(page, commands, role, prefix) {
  const all = [];
  for (const [, c] of commands) {
    if (c.config.role > role) continue;
    all.push(c.config.name);
  }
  all.sort();
  const totalPages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, page), totalPages);
  const slice = all.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const lines = [
    `━━━☠️ TSUKYO AI — PAGE ${current}/${totalPages} ☠️━━━`,
    "",
    slice.map(name => `➥× ${prefix}${name}`).join("\n"),
    "",
    current < totalPages
      ? `➥ Next: ${prefix}help ${current + 1}`
      : `➥ Use: ${prefix}help [command] for details`
  ];
  return lines.join("\n");
}
