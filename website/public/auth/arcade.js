// Pixel art from the approved Study Tutor sprite sketch.
const spriteColors = {"a":"#1d142b","r":"#e54854","s":"#a82747","l":"#ff7880","w":"#fff5d7","i":"#d9c7b5","k":"#ffd563","g":"#bc7e44","b":"#291838","d":"#ecac54","p":"#fff3b9","t":"#b67846","n":"#fa6683","m":"#a45b47"};
const openTeeth = [
  "............................",
  "............................",
  ".........aaaaaaaaaaaaa......",
  ".......aaallllllllllllaa....",
  ".......arrrrrrrrrrrrrrrraa..",
  ".......arrrrrrrrrrrrrrrrra..",
  ".....aaarrrrrrrrrrrrrrrrra..",
  ".....asasssiiliiliiliiliia..",
  "aaaaaasassswwawwawwawwawwa..",
  "akkaaasaaaawwawwawwawwaww...",
  "akkkkassss.......ww.ww.ww...",
  "akkggassss..................",
  "akkggassss..................",
  "akkaaassss..................",
  "aaaaaassss.......ww.ww.ww...",
  ".....asaaaawwawwawwawwawwa..",
  ".....asaaaaiiaiiaiiaiiaiia..",
  ".....aaarrllllllllllllllra..",
  ".......arrrrrrrrrrrrrrrrra..",
  ".......arrrrrrrrrrrrrrrr....",
  ".......aaassssssssssssaa....",
  ".........aaaaaaaaaaaaa......",
  "............................",
];

const closedTeeth = [
  "............................",
  "............................",
  "............................",
  "............................",
  ".........aaaaaaaaaaaaa......",
  ".......aaallllllllllllaa....",
  ".....aaarrrrrrrrrrrrrrrraa..",
  ".....asarrrrrrrrrrrrrrrrra..",
  "aaaaaasarrrrrrrrrrrrrrrrra..",
  "akkaaasasssiiliiliiliiliia..",
  "akkkkasassswwawwawwawwawwa..",
  "akkggasaaaawwawwawwawwaww...",
  "akkggasaaaawwawwawwawwawwa..",
  "akkaaasaaaaiiaiiaiiaiiaiia..",
  "aaaaaasarrllllllllllllllra..",
  ".....asarrrrrrrrrrrrrrrrra..",
  ".....asarrrrrrrrrrrrrrrr....",
  ".....aaaaassssssssssssaa....",
  ".........aaaaaaaaaaaaa......",
  "............................",
  "............................",
  "............................",
  "............................",
];

const diploma = [
  "............................",
  ".......bbbbbbbbbbbbbb.......",
  ".......bddddddddddddb.......",
  ".......bdppppppppppdb.......",
  ".......bdppppppppppdb.......",
  ".......bdppttttttppdb.......",
  ".......bdppppppppppdb.......",
  ".......bdppttttttppdb.......",
  ".......bdppppppppppdb.......",
  ".......bdpptttttpppdb.......",
  ".......bdppppppppppdb.......",
  ".......bdpptttpppppdb.......",
  ".......bdppppppppppdb.......",
  ".......bdppppppppppdb.......",
  ".......bdpppppppkkkkb.......",
  ".......bdppppppmkkkkm.......",
  ".......bdppppppkkppkk.......",
  ".......bdddddddkkppkk.......",
  ".......bdddddddmkkkkm.......",
  ".......bbbbbbbbnkkkkn.......",
  "...............nn..nn.......",
  "...............nn..nn.......",
  "...............nn...........",
];

const columns = 27;
const rows = 21;
const tile = 20;
const side = { right: [1, 0], down: [0, 1], left: [-1, 0], up: [0, -1] };
const keys = { ArrowRight: "right", d: "right", ArrowDown: "down", s: "down",
  ArrowLeft: "left", a: "left", ArrowUp: "up", w: "up" };
const layout = [
  [3, 3, 5, 2], [10, 2, 2, 4], [14, 3, 4, 2], [21, 2, 3, 3], [19, 6, 5, 2],
  [3, 7, 2, 5], [5, 10, 3, 2], [7, 7, 5, 1], [10, 8, 2, 3], [14, 7, 3, 2],
  [15, 9, 2, 4], [18, 10, 5, 1], [23, 10, 2, 4], [6, 14, 2, 4], [2, 14, 2, 3],
  [10, 13, 2, 4], [12, 15, 2, 2], [14, 15, 3, 2], [19, 13, 2, 4], [21, 17, 3, 2],
  [3, 18, 2, 1], [10, 18, 4, 1], [16, 18, 2, 1],
];
const bugArt = ["..o...o...", ".oor.roo..", ".orrrrro..", "orwrrwroo.", "orbrwbroo.", "orrrrrooo.", ".orrorro..", "..o..o...."];
const boostArt = ["....aa....", "...aaaa...", "..aadbaa..", ".aadbbbaa.", "aadbbdbbaa", "aabbdbaaaa", ".aaabaaaa.", "..aaaaaa..", "....aa...."];
const directions = Object.keys(side);
const angle = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 };
const cell = (x, y) => y * columns + x;
const xOf = id => id % columns;
const yOf = id => Math.floor(id / columns);

export function makeRound(number = 1, lives = 3) {
  const flip = x => number % 2 ? x : columns - 1 - x;
  const walls = Array.from({ length: columns * rows }, (_, id) =>
    !xOf(id) || !yOf(id) || xOf(id) === columns - 1 || yOf(id) === rows - 1);
  for (const [x, y, width, height] of layout) {
    for (let j = y; j < y + height; j++) {
      for (let i = x; i < x + width; i++) walls[cell(flip(i), j)] = true;
    }
  }
  const neighbors = walls.map((wall, id) => wall ? {} : Object.fromEntries(
    directions.flatMap(direction => {
      const [dx, dy] = side[direction];
      const next = cell(xOf(id) + dx, yOf(id) + dy);
      return walls[next] === false ? [[direction, next]] : [];
    })));
  const spawn = cell(flip(4), 6);
  const exit = cell(flip(24), 8);
  const fluoride = new Set([[2, 2], [25, 18], [3, 13]].map(([x, y]) => cell(flip(x), y)));
  const bugs = [[18, 2, "#fb7290"], [23, 15, "#bc94ff"], [9, 11, "#77dfab"]].map(([x, y, color]) => {
    const home = cell(flip(x), y);
    return { home, from: home, at: home, color, delay: 0 };
  });
  const reserved = new Set([spawn, exit, ...fluoride, ...bugs.map(bug => bug.home)]);
  const plaque = new Set(walls.flatMap((wall, id) => wall || reserved.has(id) ? [] : [id]));
  return { number, lives, walls, neighbors, spawn, exit, plaque, fluoride, bugs,
    player: { from: spawn, at: spawn, facing: number % 2 ? "right" : "left", moving: null },
    next: null, ticks: 0, power: 0, safe: 0, outcome: null, notice: "" };
}

function distancesFrom(origin, neighbors) {
  const distances = new Int16Array(neighbors.length).fill(-1);
  distances[origin] = 0;
  const pending = [origin];
  for (let i = 0; i < pending.length; i++) {
    const current = pending[i];
    for (const next of Object.values(neighbors[current])) {
      if (distances[next] !== -1) continue;
      distances[next] = distances[current] + 1;
      pending.push(next);
    }
  }
  return distances;
}

export function advance(game) {
  if (game.outcome || (!game.next && !game.player.moving && !game.ticks)) return;
  const { player, bugs, neighbors } = game;
  let distances;
  game.ticks++;
  if (game.power) game.power--;
  if (game.safe) game.safe--;
  player.from = player.at;
  const exits = neighbors[player.at];
  const choice = exits[game.next] !== undefined ? game.next : player.moving;
  player.moving = exits[choice] !== undefined ? choice : null;
  if (player.moving) {
    player.at = exits[player.moving];
    player.facing = player.moving;
    if (game.ticks === 1) game.notice = "";
  }
  if (game.plaque.delete(player.at) && game.plaque.size === 0) game.notice = "Diploma unlocked. Catch it to advance.";
  if (game.fluoride.delete(player.at)) {
    game.power = 39;
    game.notice = "Fluoride boost! Chase the sugar bugs.";
  }
  for (const [index, bug] of bugs.entries()) {
    bug.previous = bug.from === bug.at ? bug.previous : bug.from;
    bug.from = bug.at;
    if (bug.delay) {
      bug.delay--;
      continue;
    }
    const rest = game.power ? 2 : game.number >= 3 ? 4 : 3;
    if ((game.ticks + index) % rest === 0) continue;
    let options = Object.values(neighbors[bug.at]);
    if (options.length > 1) options = options.filter(next => next !== bug.previous);
    distances ??= distancesFrom(player.at, neighbors);
    // The bugs pursue in short bursts and break off at different times.
    const pursuit = game.power ? -1 : (game.ticks + 7 * index) % 31 < 23 ? 1 : -1;
    bug.at = options.reduce((best, next) => pursuit * (distances[next] - distances[best]) < 0 ? next : best);
  }
  for (const bug of bugs) {
    if (bug.delay || (bug.at !== player.at && (bug.from !== player.at || bug.at !== player.from))) continue;
    if (game.power) {
      bug.from = bug.at = bug.home;
      bug.previous = undefined;
      bug.delay = 13;
      game.notice = "Sugar bug caught.";
    } else if (!game.safe) {
      game.lives--;
      if (!game.lives) {
        game.outcome = "lost";
        game.notice = "Out of lives.";
        return;
      }
      player.from = player.at = game.spawn;
      player.moving = game.next = null;
      for (const entry of bugs) {
        entry.from = entry.at = entry.home;
        entry.previous = undefined;
        entry.delay = 0;
      }
      game.ticks = 0;
      game.safe = 16;
      game.notice = "Life lost. Pick a direction to continue.";
      return;
    }
  }
  if (player.at === game.exit && !game.plaque.size) {
    game.outcome = "cleared";
    game.notice = "Diploma caught!";
  }
}

function paint(pen, art, colors, scale = 1) {
  for (const [y, row] of art.entries()) {
    for (let x = 0; x < row.length; x++) {
      const color = colors[row[x]];
      if (!color) continue;
      pen.fillStyle = color;
      pen.fillRect(Math.round((x - row.length / 2) * scale), Math.round((y - art.length / 2) * scale),
        Math.ceil(scale), Math.ceil(scale));
    }
  }
}

function atActor(pen, actor, progress, draw) {
  const x = xOf(actor.from) + (xOf(actor.at) - xOf(actor.from)) * progress;
  const y = yOf(actor.from) + (yOf(actor.at) - yOf(actor.from)) * progress;
  pen.save();
  pen.translate(Math.round((x + .5) * tile), Math.round((y + .5) * tile));
  draw();
  pen.restore();
}

function drawGame(pen, game, progress, movingDemo) {
  const { walls, plaque, fluoride, bugs, exit, player, power, ticks } = game;
  const block = (x, y, w, h, color) => {
    pen.fillStyle = color;
    pen.fillRect(x, y, w, h);
  };
  block(0, 0, columns * tile, rows * tile, "#090e23");
  for (const [id, wall] of walls.entries()) {
    if (!wall) continue;
    const px = xOf(id) * tile;
    const py = yOf(id) * tile;
    block(px, py, tile, tile, "#182854");
    const skin = "#5877ff";
    if (walls[id - columns] === false) block(px, py, tile, 2, skin);
    if (walls[id + columns] === false) block(px, py + tile - 2, tile, 2, skin);
    if (xOf(id) && walls[id - 1] === false) block(px, py, 2, tile, skin);
    if (xOf(id) < columns - 1 && walls[id + 1] === false) block(px + tile - 2, py, 2, tile, skin);
  }
  for (const id of plaque) block(xOf(id) * tile + 9, yOf(id) * tile + 9, 2, 2, "#eecb85");
  for (const id of fluoride) {
    atActor(pen, { from: id, at: id }, 0, () => paint(pen, boostArt, { a: "#3c929b", b: "#79f9e7", d: "#d4fff6" }, 2));
  }
  atActor(pen, { from: exit, at: exit }, 0, () => {
    if (plaque.size) {
      block(-9, -9, 18, 18, "#24324f");
      pen.globalAlpha = .58;
    }
    paint(pen, diploma, spriteColors);
    pen.globalAlpha = 1;
    if (plaque.size) {
      block(3, 3, 5, 4, "#ffd563");
      block(4, 1, 3, 2, "#ffd563");
    }
  });
  for (const bug of bugs) {
    if (bug.delay) continue;
    const color = power ? (power < 11 && ticks % 2 ? "#e5fff6" : "#6dd2ef") : bug.color;
    atActor(pen, bug, progress, () => paint(pen, bugArt, { o: "#2c153a", r: color, w: "#fff4e8", b: "#211a34" }, 2));
  }
  atActor(pen, player, progress, () => {
    pen.rotate(angle[player.facing]);
    paint(pen, (player.moving || movingDemo) && (ticks % 2) ? closedTeeth : openTeeth, spriteColors);
  });
}

function setupArcade(canvas, pen) {
  const get = id => document.getElementById(id);
  const play = get("arcade-play");
  const motion = get("arcade-motion");
  const arrows = get("arcade-directions");
  const status = get("arcade-status");
  const help = get("arcade-help");
  const instructions = get("arcade-instructions");
  const preference = matchMedia("(prefers-reduced-motion: reduce)");
  let phase = "demo";
  let paused = preference.matches;
  let game = makeRound();
  let frame = 0;
  let previous;
  let remainder = 0;
  let demoTime = 0;
  let notice;

  function updateHud() {
    get("arcade-round").textContent = "Round " + String(game.number).padStart(2, "0");
    get("arcade-plaque").textContent = game.plaque.size ? "Plaque " + game.plaque.size : "Diploma unlocked";
    get("arcade-lives").textContent = "Lives " + game.lives;
    if (phase === "playing" && game.notice !== notice) {
      notice = game.notice;
      status.textContent = notice;
      status.hidden = !notice;
    }
  }

  function showDemo() {
    const first = 4;
    const last = 24;
    const path = (demoTime * 5) % ((last - first) * 2);
    const facing = path <= last - first ? "right" : "left";
    const x = first + Math.min(path, 2 * (last - first) - path);
    game.player.at = game.player.from = cell(Math.round(x), 1);
    game.player.facing = facing;
    game.ticks = Math.floor(demoTime * 8);
  }

  function active() {
    return !paused && !instructions.open && !document.hidden && (phase === "demo" || phase === "playing");
  }

  function tick(now) {
    frame = 0;
    const seconds = previous === undefined ? 0 : Math.min(.25, (now - previous) / 1000);
    previous = now;
    if (phase === "demo") {
      demoTime += seconds;
      showDemo();
      drawGame(pen, game, 1, !preference.matches);
    } else {
      const interval = Math.max(.095, .145 - (game.number - 1) * .008);
      remainder += seconds;
      while (remainder >= interval && !game.outcome) {
        remainder -= interval;
        advance(game);
        updateHud();
      }
      drawGame(pen, game, game.outcome ? 1 : remainder / interval, false);
      if (game.outcome) {
        phase = game.outcome;
        play.textContent = phase === "cleared" ? "Next round" : "Play again";
        arrows.hidden = true;
        play.focus();
        updateMotion();
        return;
      }
    }
    if (active()) frame = requestAnimationFrame(tick);
  }

  function updateMotion() {
    motion.hidden = phase === "lost" || phase === "cleared";
    motion.textContent = paused ? (phase === "demo" ? "Play animation" : "Resume game") :
      (phase === "demo" ? "Pause animation" : "Pause game");
    if (active()) {
      if (!frame) frame = requestAnimationFrame(tick);
    } else {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      previous = undefined;
    }
  }

  function move(direction) {
    if (phase !== "playing" || paused || instructions.open) return;
    if (!game.ticks && game.neighbors[game.player.at][direction] === undefined) return;
    game.next = direction;
  }

  play.addEventListener("click", () => {
    const ending = phase === "playing";
    const cleared = phase === "cleared";
    game = makeRound(cleared ? game.number + 1 : 1, cleared ? game.lives : 3);
    phase = ending ? "demo" : "playing";
    demoTime = remainder = 0;
    paused = ending && preference.matches;
    game.notice = ending ? "" : "Choose a direction to start.";
    notice = game.notice;
    status.hidden = ending;
    status.textContent = notice;
    arrows.hidden = ending;
    play.textContent = ending ? "Play dental maze" : "End game";
    if (!ending) canvas.focus();
    updateHud();
    drawGame(pen, game, 1, false);
    updateMotion();
  });
  motion.addEventListener("click", () => {
    paused = !paused;
    updateMotion();
  });
  arrows.addEventListener("click", event => {
    const button = event.target.closest("[data-move]");
    if (button) move(button.dataset.move);
  });
  help.addEventListener("click", () => {
    get("arcade-instructions-state").textContent = phase === "playing" ? "Game paused" : "";
    instructions.showModal();
    updateMotion();
  });
  instructions.addEventListener("close", () => {
    help.focus();
    updateMotion();
  });
  canvas.closest("section").addEventListener("keydown", event => {
    const direction = keys[event.key] ?? keys[event.key.toLowerCase()];
    if (phase !== "playing" || instructions.open || !direction || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    move(direction);
  });
  preference.addEventListener("change", event => {
    if (phase !== "demo") return;
    paused = event.matches;
    updateMotion();
  });
  document.addEventListener("visibilitychange", updateMotion);

  play.textContent = "Play dental maze";
  get("arcade-hud").hidden = false;
  get("arcade-actions").hidden = false;
  updateHud();
  drawGame(pen, game, 1, false);
  updateMotion();
}

if (typeof document !== "undefined") {
  const canvas = document.getElementById("study-arcade");
  const pen = canvas?.getContext("2d");
  if (pen) setupArcade(canvas, pen);
}
