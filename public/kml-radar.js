/* The KML AOI radar of Dam Simulations, for every 3D view of the dam: north up, with the
   study-area outline, the reservoir shore, the dam line and where the camera is. */
(function () {
  const RESERVOIR = [[73.81359225520288,19.36705049967041],[73.81003362876500,19.37189160411684],[73.80677686514839,19.36790670820058],[73.80741440200030,19.36018199704819],[73.80906339732395,19.35110699391525],[73.80556831969304,19.34713662042249],[73.80621973124700,19.33390841427018],[73.80978874359378,19.32803088143271],[73.81341448002868,19.32709963683946],[73.81551585535152,19.32106990709616],[73.82037850255506,19.32072239610652],[73.82454961703225,19.31989906417269],[73.82667380632871,19.32072157825761],[73.82930006421680,19.32070414334045],[73.83197639699782,19.31895723457735],[73.83461158487390,19.31605693032952],[73.83719583998392,19.31391613597766],[73.83838957495071,19.31181244557153],[73.84130310278979,19.31168898177816],[73.84342056668844,19.31241319745332],[73.84301848573789,19.31145258264327],[73.83991102342112,19.30961095101209],[73.83722865413944,19.30666427818150],[73.83536804518488,19.30644455722281],[73.83480435198423,19.30402113419218],[73.83191565907048,19.30419809538976],[73.83185609915765,19.30031343360081],[73.82951286869843,19.30008684990997],[73.82872678910302,19.29846797770368],[73.82646815299938,19.29940169846129],[73.82213156416451,19.30010872834517],[73.81852787893808,19.30212783143116],[73.81779636483226,19.30095777599767],[73.81583237218766,19.30007786782320],[73.81575241922467,19.29811103392622],[73.81238571124790,19.29848003017165],[73.80981497449898,19.29320167149940],[73.81532885393197,19.29166272926142],[73.82001998721658,19.29267645555194],[73.82388021857129,19.29276896386236],[73.82837388890884,19.29099048088684],[73.83999553906638,19.29606851071963],[73.85231832725508,19.29930252223797],[73.85751919776909,19.30283682708775],[73.86783934472925,19.30081528344692],[73.88111845804445,19.30262140415843],[73.88493405455836,19.31852239792406],[73.88162944296512,19.31901958175941],[73.88108871718232,19.32236141415425],[73.87691496094530,19.32259938856082],[73.87353224199886,19.32354310830840],[73.87125303634015,19.31971480194236],[73.86771151761752,19.31869197129917],[73.86434305709844,19.31944464446608],[73.86318587505528,19.32344496857452],[73.85813325941369,19.32631776182972],[73.85102283718798,19.33186247352787],[73.85098055219269,19.33682329603520],[73.85298701864656,19.34147350077505],[73.85025380507906,19.34638231919937],[73.84549757533840,19.35098171313827],[73.83587830387367,19.35545456199503],[73.82751235482898,19.36311198495496],[73.82471463873014,19.36836184071327],[73.81876114929925,19.36788030537844],[73.81737075655067,19.36178467354599],[73.81784506288312,19.35400777029494],[73.81496782933435,19.36441496415387]];
  const AOI = [[73.79526777565314,19.37381065529257],[73.79583750890041,19.32626781789419],[73.79796261118939,19.28730646077045],[73.89042943195633,19.29130391871035],[73.88239080779975,19.37447101636715]];
  const DAM = [[73.88112, 19.30262], [73.88493, 19.31852]];

  const lons = AOI.map(p => p[0]), lats = AOI.map(p => p[1]);
  const west = Math.min(...lons), east = Math.max(...lons), south = Math.min(...lats), north = Math.max(...lats);
  const narrow = Math.cos((south * Math.PI) / 180);

  const make = (tag, style, text) => {
    const el = document.createElement(tag);
    el.style.cssText = style;
    if (text) el.textContent = text;
    return el;
  };

  /**
   * Builds the radar inside host. getView() gives { lon, lat, camLon, camLat, level } for the
   * point being looked at, the camera and the water level, or null. Returns a function that removes it.
   */
  window.createKmlRadar = function (host, getView) {
    if (!document.getElementById('kml-radar-css')) {
      const css = make('style', '', '[data-radar-folded]{width:max-content!important}');
      css.id = 'kml-radar-css';
      document.head.append(css);
    }
    const box = make('div', 'display:flex;flex-direction:column;gap:6px;width:100%;padding:9px;border-radius:14px;box-sizing:border-box;background:rgba(10,18,34,.93);border:1px solid rgba(148,163,184,.25);color:#cbd5e1;font:10px/1.3 "JetBrains Mono",ui-monospace,monospace');
    const head = make('div', 'display:flex;align-items:center;gap:6px;white-space:nowrap');
    const title = make('strong', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:#fcd34d', 'KML AOI RADAR (NORTH-UP)');
    const datum = make('span', 'color:#94a3b8', 'WGS84');
    const fold = make('button', 'border:1px solid rgba(255,255,255,.2);background:transparent;color:#e2e8f0;border-radius:5px;width:18px;height:18px;padding:0;cursor:pointer;line-height:1');
    fold.type = 'button';
    head.append(title, datum, fold);
    const canvas = make('canvas', 'width:100%;border-radius:10px;background:rgba(2,6,23,.9);border:1px solid rgba(71,85,105,.7)');
    canvas.width = 440;
    canvas.height = 248;
    const foot = make('div', 'display:flex;justify-content:space-between;flex-wrap:wrap;gap:2px 8px;font-size:9.5px');
    const coords = make('span', '');
    const level = make('span', 'color:#34d399');
    foot.append(coords, level);
    box.append(head, canvas, foot);
    host.append(box);

    // Folded to a small button on narrow screens, where it would cover the view
    const roomy = () => window.innerWidth > 900 && window.innerHeight >= 640;
    let open = roomy(), chosen = false;
    const show = () => {
      canvas.style.display = datum.style.display = open ? '' : 'none';
      foot.style.display = open ? 'flex' : 'none';
      title.textContent = open ? 'KML AOI RADAR (NORTH-UP)' : 'RADAR';
      host.toggleAttribute('data-radar-folded', !open);
      fold.textContent = open ? '–' : '+';
      fold.title = fold.ariaLabel = open ? 'Fold the radar' : 'Show the radar';
    };
    fold.addEventListener('click', () => { open = !open; chosen = true; show(); draw(); });
    // Follows the window until the person folds or opens it themselves
    const fit = () => { if (!chosen && open !== roomy()) { open = roomy(); show(); draw(); } };
    window.addEventListener('resize', fit);

    const ink = canvas.getContext('2d');
    const pad = 22;
    const scale = Math.min((canvas.width - 2 * pad) / ((east - west) * narrow), (canvas.height - 2 * pad) / (north - south));
    const offX = (canvas.width - (east - west) * narrow * scale) / 2;
    const offY = (canvas.height - (north - south) * scale) / 2;
    const at = ([lon, lat]) => [offX + (lon - west) * narrow * scale, offY + (north - lat) * scale];
    const trace = points => {
      ink.beginPath();
      points.forEach((p, i) => ink[i ? 'lineTo' : 'moveTo'](...at(p)));
    };
    const draw = () => {
      const view = getView();
      if (!open) return;
      ink.clearRect(0, 0, canvas.width, canvas.height);
      ink.lineWidth = 2.4;
      ink.strokeStyle = 'rgba(251,191,36,.55)';
      trace(AOI); ink.closePath(); ink.stroke();
      ink.fillStyle = 'rgba(14,116,144,.65)';
      ink.strokeStyle = '#38bdf8';
      ink.lineWidth = 2.8;
      trace(RESERVOIR); ink.closePath(); ink.fill(); ink.stroke();
      ink.strokeStyle = '#f43f5e';
      ink.lineWidth = 5.2;
      trace(DAM); ink.stroke();
      if (!view) return;
      // The camera, held at the edge when it is off the map
      const [x, y] = at([view.camLon, view.camLat]);
      ink.fillStyle = '#fde047';
      ink.beginPath();
      ink.arc(Math.max(8, Math.min(canvas.width - 8, x)), Math.max(8, Math.min(canvas.height - 8, y)), 6.4, 0, Math.PI * 2);
      ink.fill();
      coords.textContent = view.lat.toFixed(4) + '°N, ' + view.lon.toFixed(4) + '°E';
      level.textContent = Number.isFinite(view.level) ? view.level.toFixed(2) + ' m' : '';
    };
    show();
    draw();
    const timer = window.setInterval(draw, 150);
    return () => { window.clearInterval(timer); window.removeEventListener('resize', fit); box.remove(); };
  };
})();
