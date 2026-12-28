@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package app.armada.remote

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.Text
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.activity.result.PickVisualMediaRequest
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val vm: SessionVm by viewModels()
    private val notifPerm = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        takeRunIdFromIntent(intent?.getStringExtra("runId") ?: intent?.data?.getQueryParameter("runId"))
        if (intent?.data != null) vm.bind(intent.data.toString())
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
        setContent { AppearanceRoot(vm) }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        takeRunIdFromIntent(intent.getStringExtra("runId") ?: intent.data?.getQueryParameter("runId"))
        intent.data?.let { vm.bind(it.toString()) }
        vm.adoptPendingOpen()
    }
}

val LocalAppTheme = compositionLocalOf { "dark" }
val LocalFontScale = compositionLocalOf { "normal" }

@Composable
fun rememberTickingNow(ticking: Boolean): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(ticking) {
        now = System.currentTimeMillis()
        if (!ticking) return@LaunchedEffect
        while (true) {
            delay(1_000)
            now = System.currentTimeMillis()
        }
    }
    return now
}

fun appearanceTextScale(scale: String): Float = when (scale) {
    "large" -> 1.25f
    "xlarge" -> 1.5f
    else -> 1f
}

@Composable
fun AppearanceRoot(vm: SessionVm) {
    val theme by vm.theme.collectAsState()
    val fontScale by vm.fontScale.collectAsState()
    val textScale = appearanceTextScale(fontScale)
    val dark = theme != "light"
    val scheme = armadaColorScheme(dark)
    val palette = iosPalette(dark)
    val density = LocalDensity.current
    val view = LocalView.current
    SideEffect {
        val window = (view.context as ComponentActivity).window
        WindowCompat.getInsetsController(window, view).isAppearanceLightStatusBars = !dark
        WindowCompat.getInsetsController(window, view).isAppearanceLightNavigationBars = !dark
    }
    MaterialTheme(colorScheme = scheme) {
        CompositionLocalProvider(
            LocalAppTheme provides theme,
            LocalFontScale provides fontScale,
            LocalIosFill provides iosFill(dark),
            LocalIosPalette provides palette,
            LocalDensity provides Density(density = density.density, fontScale = textScale),
        ) { Root(vm) }
    }
}

@Composable
fun Root(vm: SessionVm) {
    val state by vm.state.collectAsState()
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val obs = LifecycleEventObserver { _, e ->
            when (e) {
                Lifecycle.Event.ON_START -> vm.setForeground(true)
                Lifecycle.Event.ON_STOP -> vm.setForeground(false)
                else -> {}
            }
        }
        owner.lifecycle.addObserver(obs)
        onDispose { owner.lifecycle.removeObserver(obs) }
    }
    LaunchedEffect(Unit) { vm.adoptPendingOpen() }
    if (!state.bound) BindScreen(vm, state) else FleetNav(vm, state)
}

@Composable
fun BindScreen(vm: SessionVm, state: UiState) {
    var paste by remember { mutableStateOf("") }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column(Modifier.statusBarsPadding()) {
                IosNavBar("绑定")
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            GroupedSection("粘贴 App 邀请") {
                IosTextField(
                    value = paste,
                    onValueChange = { paste = it },
                    placeholder = "armada-relay://op?…",
                    modifier = Modifier.fillMaxWidth().heightIn(min = 120.dp).padding(16.dp),
                    minLines = 4,
                    maxLines = 8,
                )
                GroupedDivider()
                Box(Modifier.padding(16.dp)) {
                    BarButton("绑定", filled = true, expand = true, enabled = paste.isNotBlank()) { vm.bind(paste) }
                }
            }
            state.bindError?.let {
                Text(it, color = StatusRed, modifier = Modifier.padding(horizontal = 20.dp))
            }
            Text(
                "绑定后按「机器 → 工作区」选仓。点进仓看任务，顶部派发。",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FleetNav(vm: SessionVm, state: UiState) {
    val nav = rememberNavController()
    LaunchedEffect(state.pendingOpenRunId) {
        val id = state.pendingOpenRunId ?: return@LaunchedEffect
        nav.navigate(runNavRoute(id)) { popUpTo("fleet") }
        vm.consumePendingOpen()
    }
    NavHost(nav, startDestination = "fleet") {
        composable("fleet") {
            FleetScreen(
                vm,
                state,
                onOpen = { nav.navigate(workspaceNavRoute(it.workspaceId)) },
                onSettings = { nav.navigate("settings") },
            )
        }
        composable("settings") { SettingsScreen(vm, onBack = { nav.popBackStack() }) }
        composable(
            "ws?id={id}",
            arguments = listOf(navArgument("id") { type = NavType.StringType }),
        ) { entry ->
            val id = entry.arguments?.getString("id").orEmpty()
            val w = liveWorkspace(id, state.workspaces) ?: return@composable
            WorkspaceScreen(
                vm,
                state,
                w,
                onBack = { nav.popBackStack() },
                onOpenRun = { nav.navigate(runNavRoute(it)) },
            )
        }
        composable(
            "run?id={id}",
            arguments = listOf(navArgument("id") { type = NavType.StringType }),
        ) { entry ->
            RunDetailScreen(
                vm,
                state,
                entry.arguments?.getString("id").orEmpty(),
                onBack = { nav.popBackStack() },
                onOpenFile = { nav.navigate(fileNavRoute(entry.arguments?.getString("id").orEmpty(), it)) },
                onOpenChat = { nav.navigate(chatNavRoute(entry.arguments?.getString("id").orEmpty())) },
            )
        }
        composable(
            "chat?runId={runId}",
            arguments = listOf(navArgument("runId") { type = NavType.StringType }),
        ) { entry ->
            ChatHistoryScreen(
                vm,
                entry.arguments?.getString("runId").orEmpty(),
                onBack = { nav.popBackStack() },
            )
        }
        composable(
            "file?runId={runId}&path={path}",
            arguments = listOf(
                navArgument("runId") { type = NavType.StringType },
                navArgument("path") { type = NavType.StringType },
            ),
        ) { entry ->
            val runId = entry.arguments?.getString("runId").orEmpty()
            val path = entry.arguments?.getString("path").orEmpty()
            WorkspaceFileScreen(
                vm,
                runId,
                path,
                onBack = { nav.popBackStack() },
                onOpenFile = { nav.navigate(fileNavRoute(runId, it)) },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FleetScreen(vm: SessionVm, state: UiState, onOpen: (WorkspaceDto) -> Unit, onSettings: () -> Unit) {
    val groups = state.workspaces.groupBy { it.machineId }
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    val canvas = if (LocalAppTheme.current == "dark") MaterialTheme.colorScheme.background else MaterialTheme.colorScheme.surfaceVariant
    Scaffold(
        containerColor = canvas,
        topBar = {
            Column(Modifier.statusBarsPadding().background(MaterialTheme.colorScheme.background)) {
                IosNavBar(
                    title = "舰队",
                    leading = NavAction("解绑") { vm.unbind() },
                    trailing = listOf(
                        NavAction("设置", onClick = onSettings),
                        NavAction("刷新", onClick = {
                            scope.launch {
                                refreshing = true
                                try {
                                    vm.refresh()
                                } finally {
                                    refreshing = false
                                }
                            }
                        }),
                    ),
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
    ) { pad ->
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    try {
                        vm.refresh()
                    } finally {
                        refreshing = false
                    }
                }
            },
            modifier = Modifier.padding(pad),
        ) {
        LazyColumn(Modifier.fillMaxSize()) {
            if (state.hubOffline) {
                item {
                    Text(
                        "中台离线或没有打开的仓",
                        modifier = Modifier.padding(20.dp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            visibleReloadNotice(state.cursorReload?.notice)?.let { notice ->
                item {
                    Text(
                        notice,
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                        color = LocalIosPalette.current.orange,
                    )
                }
            }
            groups.forEach { (mid, slots) ->
                item {
                    val name = slots.firstOrNull { it.machineName.isNotEmpty() }?.machineName ?: mid
                    val online = slots.any { it.online }
                    val machineUnread = vm.unreadCount(MarkReadScope.Machine(mid))
                    Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
                        Row(
                            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Box(Modifier.size(8.dp).clip(CircleShape).background(if (online) StatusGreen else StatusGray))
                            Spacer(Modifier.width(8.dp))
                            Text(name, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                            if (machineUnread > 0) {
                                Text(
                                    "全部已读",
                                    color = MaterialTheme.colorScheme.onSurface,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier
                                        .clickable { vm.markAllRead(MarkReadScope.Machine(mid)) }
                                        .padding(horizontal = 4.dp, vertical = 10.dp),
                                )
                            }
                        }
                        if (vm.machineNeedsReload(mid) && online) {
                            val pending = vm.machineReloadPending(mid)
                            val banner = RoundedCornerShape(8.dp)
                            if (pending != null) {
                                Row(
                                    Modifier
                                        .padding(horizontal = 12.dp, vertical = 4.dp)
                                        .fillMaxWidth()
                                        .clip(banner)
                                        .background(StatusBlue.copy(alpha = 0.10f))
                                        .border(1.dp, StatusBlue.copy(alpha = 0.25f), banner)
                                        .padding(horizontal = 8.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 2.dp, color = StatusBlue)
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        when (pending) {
                                            "skip" -> "正在跳过…"
                                            "now" -> "正在 Reload…"
                                            else -> "空闲后 Reload…"
                                        },
                                        color = StatusBlue,
                                        fontSize = 12.sp,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (pending != "skip") {
                                        Text(
                                            "取消",
                                            fontSize = 12.sp,
                                            color = MaterialTheme.colorScheme.onSurface,
                                            modifier = Modifier.clickable(enabled = state.reloadBusy[mid] == null) {
                                                vm.setCursorReload("skip", machineId = mid)
                                            },
                                        )
                                    }
                                }
                            } else {
                                Column(
                                    Modifier
                                        .padding(horizontal = 12.dp, vertical = 4.dp)
                                        .fillMaxWidth()
                                        .clip(banner)
                                        .background(LocalIosPalette.current.orange.copy(alpha = 0.10f))
                                        .border(1.dp, LocalIosPalette.current.orange.copy(alpha = 0.25f), banner)
                                        .padding(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text("扩展待 Reload", fontSize = 12.sp, color = LocalIosPalette.current.orange)
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                        listOf(
                                            "now" to "立即",
                                            "when-idle" to "空闲后",
                                            "skip" to "跳过",
                                        ).forEach { (action, label) ->
                                            val filled = action == "now"
                                            val shape = RoundedCornerShape(8.dp)
                                            Text(
                                                label,
                                                fontSize = 12.sp,
                                                color = if (filled) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                                                textAlign = TextAlign.Center,
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .clip(shape)
                                                    .background(if (filled) MaterialTheme.colorScheme.primary else Color.Transparent)
                                                    .then(if (action == "when-idle") Modifier.border(1.dp, MaterialTheme.colorScheme.outline, shape) else Modifier)
                                                    .clickable { vm.setCursorReload(action, machineId = mid) }
                                                    .padding(vertical = 6.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        fleetClusters(slots) { it.workspaceRoot }.forEach { cluster ->
                            FleetClusterBlock(cluster, vm, state, onOpen)
                        }
                    }
                }
            }
        }
        }
    }
}

@Composable
fun FleetClusterBlock(
    cluster: FleetCluster<WorkspaceDto>,
    vm: SessionVm,
    state: UiState,
    onOpen: (WorkspaceDto) -> Unit,
) {
    val dark = LocalAppTheme.current == "dark"
    val shape = RoundedCornerShape(14.dp)
    val cursorHeader = if (dark) MaterialTheme.colorScheme.surfaceVariant else MaterialTheme.colorScheme.outline
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(shape)
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, MaterialTheme.colorScheme.outline, shape),
    ) {
        if (cluster.boxed) {
            val inverted = cluster.tone == FleetTone.ChatGpt
            Text(
                cluster.label,
                color = if (inverted) MaterialTheme.colorScheme.background else MaterialTheme.colorScheme.onSurface,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .fillMaxWidth()
                    .background(if (inverted) MaterialTheme.colorScheme.onSurface else cursorHeader)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            )
        }
        cluster.slots.forEachIndexed { index, w ->
            val unread = vm.unreadCount(MarkReadScope.Workspace(w.machineId, w.workspaceRoot))
            val live = state.board.runs.any { it.machineId == w.machineId && it.workspaceRoot == w.workspaceRoot && it.isLive }
            if (index > 0 || cluster.boxed) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outline, modifier = Modifier.padding(start = if (cluster.boxed && index == 0) 0.dp else 16.dp))
            }
            if (w.workspaceRoot == "chatgpt:monitor") {
                Box(
                    Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 16.dp),
                    contentAlignment = Alignment.CenterStart,
                ) {
                    Text(
                        "需要用监控启动",
                        color = LocalIosPalette.current.orange,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
                return@forEachIndexed
            }
            SwipeActionRow(
                trailing = if (unread > 0) listOf(
                    SwipeAction("全部已读", StatusBlue) {
                        vm.markAllRead(MarkReadScope.Workspace(w.machineId, w.workspaceRoot))
                    },
                ) else emptyList(),
            ) {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable { onOpen(w) }.padding(horizontal = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        w.label.ifBlank { w.workspaceRoot.substringAfterLast('/').substringAfterLast('\\') },
                        fontSize = 17.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (live) {
                        Spacer(Modifier.width(8.dp))
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = StatusBlue)
                    }
                    if (unread > 0) {
                        Spacer(Modifier.width(12.dp))
                        Box(Modifier.size(8.dp).clip(CircleShape).background(StatusRed))
                    }
                    Spacer(Modifier.width(10.dp))
                    Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 20.sp)
                }
            }
        }
    }
}

@Composable
fun WorkspaceScreen(vm: SessionVm, state: UiState, workspace: WorkspaceDto, onBack: () -> Unit, onOpenRun: (String) -> Unit) {
    var tab by remember { mutableStateOf(BoardColumn.Completed) }
    var showArchived by remember { mutableStateOf(false) }
    var showDispatch by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var listError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val live = liveWorkspace(workspace.workspaceId, state.workspaces, workspace) ?: workspace
    val sameSlot: (RunDto) -> Boolean = { it.machineId == live.machineId && it.workspaceRoot == live.workspaceRoot }
    val openRuns = state.board.runs.filter(sameSlot)
    val hiddenRuns = state.board.hidden.filter(sameSlot)
    val boardRuns = if (showArchived) hiddenRuns else openRuns
    val columnRuns = if (showArchived) boardRuns else boardRuns.filter { it.column == tab }
    val matched = columnRuns.filter { runMatchesPromptQuery(it, query) }
    val filtered = if (!showArchived && tab == BoardColumn.Completed) {
        sortCompletedCards(matched) { state.readRev >= 0 && vm.isUnread(it) }
    } else {
        matched
    }
    val hiddenN = hiddenRuns.size
    val clockNow = rememberTickingNow(filtered.any { it.isLive && (it.endedAt ?: 0L) <= 0L })
    fun archive(run: RunDto, hide: Boolean) {
        listError = null
        vm.hideLocal(run.runId, hide)
        scope.launch {
            try {
                val next = if (hide) vm.api().archive(run.runId) else vm.api().unarchive(run.runId)
                vm.hideLocal(run.runId, hide, next)
                listError = null
                vm.refresh()
            } catch (e: Exception) {
                vm.revertHide(run.runId)
                val code = (e as? RelayException)?.code
                listError = if (hide && code == "INVALID_STATE") hideError(code) else e.uiMessage()
            }
        }
    }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column(Modifier.statusBarsPadding()) {
                IosNavBar(
                    title = live.label,
                    leading = NavAction("‹ 舰队", onClick = onBack),
                    trailing = listOf(NavAction("派发") { showDispatch = true }),
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).fillMaxSize()) {
            if (!live.canDispatch) {
                Text(
                    operatorMessage("CDP_NOT_READY"),
                    color = StatusRed,
                    modifier = Modifier.fillMaxWidth().background(StatusRed.copy(alpha = 0.08f)).padding(16.dp, 8.dp),
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                BoardColumn.entries.forEach { col ->
                    val n = openRuns.count { it.column == col }
                    val selected = archiveChipSelected(showArchived, tab == col)
                    val alert = columnHasAlert(openRuns, col) { vm.isUnread(it) }
                    Row(
                        Modifier.clip(RoundedCornerShape(10.dp))
                            .background(if (selected) AccentBlue else MaterialTheme.colorScheme.surfaceVariant)
                            .clickable {
                                showArchived = false
                                tab = col
                            }
                            .heightIn(min = 36.dp)
                            .padding(horizontal = 12.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            col.title,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            color = if (selected) OnAccent else MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                        )
                        if (n > 0) {
                            Spacer(Modifier.width(4.dp))
                            Text("$n", fontSize = 12.sp, color = if (selected) OnAccent else MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (alert) {
                            Spacer(Modifier.width(4.dp))
                            Box(Modifier.size(7.dp).clip(CircleShape).background(StatusRed))
                        }
                    }
                }
                Row(
                    Modifier.clip(RoundedCornerShape(10.dp))
                        .background(if (showArchived) AccentBlue else MaterialTheme.colorScheme.surfaceVariant)
                        .clickable { showArchived = true }
                        .heightIn(min = 36.dp)
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        "已隐藏",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (showArchived) OnAccent else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                    if (hiddenN > 0) {
                        Spacer(Modifier.width(4.dp))
                        Text("$hiddenN", fontSize = 12.sp, color = if (showArchived) OnAccent else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            IosTextField(
                value = query,
                onValueChange = { query = it },
                placeholder = "搜索标题、最初或最近的提示词",
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                maxLines = 1,
            )
            LazyColumn(Modifier.weight(1f)) {
                state.lastError?.let { item { Text(it, color = StatusRed, modifier = Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall) } }
                listError?.let { item { Text(it, color = StatusRed, modifier = Modifier.padding(20.dp), style = MaterialTheme.typography.bodySmall) } }
                if (showArchived) {
                    item {
                        Text(
                            "已隐藏的任务仍保留，可取消隐藏。",
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (filtered.isEmpty()) {
                    item {
                        Text(
                            when {
                                query.isNotBlank() -> "没有匹配的任务"
                                showArchived -> "还没有已隐藏的任务"
                                else -> "这一列还没有任务"
                            },
                            modifier = Modifier.padding(20.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                } else {
                    items(filtered, key = { it.runId }) { run ->
                        val unread = vm.isUnread(run)
                        Box(
                            Modifier
                                .padding(horizontal = 16.dp, vertical = 4.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(MaterialTheme.colorScheme.surface)
                                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp)),
                        ) {
                            SwipeActionRow(
                                trailing = listOfNotNull(
                                    if (vm.canMarkUnread(run)) {
                                        SwipeAction("标为未读", StatusOrange) { vm.markUnread(run.runId, hold = false) }
                                    } else null,
                                    when {
                                        showArchived -> SwipeAction("取消隐藏", StatusGray) { archive(run, false) }
                                        run.showsArchive -> SwipeAction("隐藏", StatusRed) { archive(run, true) }
                                        else -> null
                                    },
                                ),
                            ) {
                                Box(Modifier.fillMaxWidth().clickable { onOpenRun(run.runId) }.padding(end = 12.dp, top = 10.dp, bottom = 10.dp)) {
                                    RunRow(run, unread, clockNow)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if (showDispatch) {
        DispatchModal(
            vm = vm,
            workspace = workspace,
            followupRunId = null,
            onSent = { tab = it },
            onDismiss = { showDispatch = false },
        )
    }
}

@Composable
fun RunRow(run: RunDto, unread: Boolean, nowMs: Long = System.currentTimeMillis()) {
    val statusColor = when {
        run.pendingAsk != null -> StatusRed
        unread && run.status == "completed" -> StatusGreen
        unread && run.status in setOf("error", "aborted", "unknown") -> StatusRed
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val chrome = when (runRowChrome(run, unread)) {
        RowChrome.Green -> StatusGreen
        RowChrome.Red -> StatusRed
        RowChrome.None -> Color.Transparent
    }
    val elapsed = boardCardClock(run.updatedAt, run.activityAt, run.status, run.pendingAsk != null, nowMs, run.startedAt, run.endedAt)
    Row(Modifier.height(IntrinsicSize.Min), verticalAlignment = Alignment.Top) {
        Box(Modifier.width(3.dp).fillMaxHeight().background(chrome))
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Text(
                run.cardHeadline,
                maxLines = 3,
                fontSize = 15.sp,
                fontWeight = FontWeight.Medium,
                lineHeight = 21.sp,
                modifier = Modifier.weight(1f),
            )
            if (elapsed != null) {
                Spacer(Modifier.width(8.dp))
                Text(
                    elapsed,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (run.promptLines.original.isNotEmpty()) {
            Text(
                "最初 ${run.promptLines.original}",
                maxLines = 2,
                fontSize = 13.sp,
                lineHeight = 18.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
        Row(
            Modifier.padding(top = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (run.pendingAsk != null || unread) {
                Box(Modifier.size(6.dp).clip(CircleShape).background(statusColor))
                Spacer(Modifier.width(6.dp))
            }
            Text(
                taskStatusLine(run),
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = statusColor,
                maxLines = 1,
            )
        }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DispatchModal(
    vm: SessionVm,
    workspace: WorkspaceDto,
    followupRunId: String?,
    onSent: (BoardColumn) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background,
    ) {
        DispatchSheet(
            vm,
            workspace,
            followupRunId,
            onSent = {
                onSent(it)
                onDismiss()
            },
            onDismiss = onDismiss,
        )
    }
}

@Composable
fun DispatchSheet(vm: SessionVm, workspace: WorkspaceDto, followupRunId: String?, onSent: (BoardColumn) -> Unit, onDismiss: () -> Unit) {
    val state by vm.state.collectAsState()
    var prompt by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var listening by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var speechErr by remember { mutableStateOf<String?>(null) }
    var drafts by remember { mutableStateOf(listOf<ImagePrepare.Ok>()) }
    var modelId by remember { mutableStateOf("") }
    var modelMenu by remember { mutableStateOf(false) }
    var paramValues by remember { mutableStateOf(mapOf<String, String>()) }
    var modelPanel by remember { mutableStateOf("root") }
    var blobsAvailable by remember { mutableStateOf(true) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val speech = remember {
        PromptSpeech(context, emit = {
            prompt = dictationPrompt(it)
            listening = it.listening
        }, onError = { speechErr = it })
    }
    DisposableEffect(Unit) { onDispose { speech.release() } }
    LaunchedEffect(Unit) { vm.loadSnippets() }
    val micPerm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            speechErr = null
            speech.start(prompt)
        } else speechErr = dictationMessage("MIC_DENIED")
    }
    val cap = state.maxAttachments.coerceIn(1, 256)
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(cap)) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        val accepted = uris.take((cap - drafts.size).coerceAtLeast(0))
        if (uris.size > accepted.size) err = operatorMessage("ATTACHMENT_COUNT")
        val next = drafts.toMutableList()
        for ((i, uri) in accepted.withIndex()) {
            when (val got = prepareImageForUpload(context, uri, "image-$i")) {
                is ImagePrepare.Ok -> next += got
                is ImagePrepare.Fail -> err = if (got.code == "CONVERT") "无法转换这张图" else operatorMessage(got.code)
            }
        }
        drafts = next
    }
    fun addClipboard() {
        val uri = clipboardImageUri(context)
        if (uri == null) return
        if (!canAcceptMoreAttachments(drafts.size, 1, cap)) {
            err = operatorMessage("ATTACHMENT_COUNT")
            return
        }
        when (val got = prepareImageForUpload(context, uri, "paste")) {
            is ImagePrepare.Ok -> drafts = drafts + got
            is ImagePrepare.Fail -> err = if (got.code == "CONVERT") "无法转换这张图" else operatorMessage(got.code)
        }
    }
    val live = liveWorkspace(workspace.workspaceId, state.workspaces, workspace) ?: workspace
    val trimmed = prompt.trim()
    val chatgptTextOnly = live.workspaceRoot.startsWith("chatgpt:")
    val models = if (chatgptTextOnly) emptyList() else live.models
    val pickedModel = models.firstOrNull { it.id == modelId }?.id.orEmpty()
    val followupTarget = followupRunId?.let { id ->
        state.board.runs.firstOrNull { it.runId == id } ?: state.board.hidden.firstOrNull { it.runId == id }
    }
    val photoEnabled = !chatgptTextOnly && followupAllowsImages(followupTarget)
    val injectReady = if (followupRunId == null) live.canDispatch else live.canFollowupInject
    val canSend = injectReady && !sending && !listening && (trimmed.isNotEmpty() || (photoEnabled && drafts.isNotEmpty()))
    fun send() {
        if (listening) {
            speech.stop()
            return
        }
        if (!canSend) return
        sending = true
        scope.launch {
            try {
                val ids = mutableListOf<String>()
                if (photoEnabled) {
                    for (draft in drafts) {
                        try {
                            ids += vm.api().uploadBlob(draft.bytes, draft.mime, draft.name).id
                        } catch (e: RelayException) {
                            if (e.code == "NO_ROUTE") {
                                blobsAvailable = false
                                drafts = emptyList()
                            }
                            throw e
                        }
                    }
                }
                val model = pickedModel.ifBlank { null }
                val picked = models.firstOrNull { it.id == model }
                val modelParams = picked?.params?.map { CursorModelParamValue(it.id, paramValues[it.id] ?: it.defaultValue) }
                val run = if (followupRunId != null) {
                    vm.api().followup(followupRunId, trimmed, ids, model, modelParams)
                } else {
                    vm.api().dispatch(live.workspaceId, trimmed, ids, model, modelParams)
                }
                vm.adoptPostedRun(run)
                onSent(run.column)
                scope.launch { vm.refresh() }
            } catch (e: Exception) {
                err = e.uiMessage()
            } finally {
                sending = false
            }
        }
    }
    Column(Modifier.fillMaxSize().navigationBarsPadding().imePadding()) {
        IosNavBar(
            title = if (followupRunId == null) "派发任务" else "续聊",
            leading = NavAction("取消") { speech.release(); onDismiss() },
            trailing = listOf(NavAction(if (sending) "发送中…" else if (followupRunId == null) "派发" else "发送", enabled = canSend, onClick = { send() })),
        )
        HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            if (!injectReady) {
                GroupedSection { Text(operatorMessage("CDP_NOT_READY"), color = StatusRed, modifier = Modifier.padding(16.dp)) }
            }
            err?.let { GroupedSection { Text(it, color = StatusRed, modifier = Modifier.padding(16.dp)) } }
            speechErr?.let { GroupedSection { Text(it, color = StatusRed, modifier = Modifier.padding(16.dp)) } }
            GroupedSection(header = if (live.machineName.isEmpty()) live.label else "${live.machineName} · ${live.label}") {
                Text(live.workspaceRoot, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp))
                if (followupRunId != null) {
                    GroupedDivider()
                    Text("在当前对话里继续，不会新开一条任务", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp))
                }
            }
            GroupedSection(
                header = "Prompt",
                footer = "语音只写入提示词，不会自动发送。",
            ) {
                if (state.snippets.isNotEmpty()) {
                    FlowRow(
                        Modifier.fillMaxWidth().padding(16.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        state.snippets.forEach { snippet ->
                            BarButton(snippet.title, compact = true) {
                                prompt = appendSnippetBody(prompt, snippet.body)
                            }
                        }
                    }
                    GroupedDivider()
                }
                if (listening) {
                    GroupedDivider()
                    Text("正在听…说完点停止，改完再派发", color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp))
                }
            }
        }
        if (drafts.isNotEmpty()) {
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                drafts.forEachIndexed { i, draft ->
                    val bmp = remember(draft.bytes) { android.graphics.BitmapFactory.decodeByteArray(draft.bytes, 0, draft.bytes.size) }
                    Box {
                        if (bmp != null) {
                            androidx.compose.foundation.Image(
                                bitmap = bmp.asImageBitmap(),
                                contentDescription = draft.name,
                                modifier = Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)),
                                contentScale = ContentScale.Crop,
                            )
                        } else {
                            Box(Modifier.size(56.dp).clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)))
                        }
                        Text(
                            "×",
                            color = Color.White,
                            modifier = Modifier
                                .align(Alignment.TopEnd)
                                .clickable { drafts = drafts.filterIndexed { idx, _ -> idx != i } }
                                .background(Color.Black.copy(alpha = 0.45f), CircleShape)
                                .padding(horizontal = 4.dp),
                        )
                    }
                }
            }
        }
        ComposerBar(
            value = prompt,
            onValueChange = { prompt = it },
            sending = sending,
            listening = listening,
            canSend = canSend,
            enabledMic = !sending,
            onMic = {
                if (listening) speech.stop()
                else if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    speechErr = null
                    speech.start(prompt)
                } else micPerm.launch(Manifest.permission.RECORD_AUDIO)
            },
            onSend = { send() },
            photoVisible = blobsAvailable,
            photoEnabled = photoEnabled && !sending && canAcceptMoreAttachments(drafts.size, 1, cap),
            onPasteImage = {
                if (clipboardImageUri(context) == null) false
                else {
                    addClipboard()
                    true
                }
            },
            onPhoto = photo@{
                if (sending) return@photo
                if (chatgptTextOnly) {
                    err = operatorMessage("CHATGPT_TEXT_ONLY")
                } else if (!followupAllowsImages(followupTarget)) {
                    err = operatorMessage("OUTBOUND_TEXT_ONLY")
                } else if (!canAcceptMoreAttachments(drafts.size, 1, cap)) {
                    err = operatorMessage("ATTACHMENT_COUNT")
                } else {
                    picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                }
            },
            onPhotoLong = {
                if (sending) return@ComposerBar
                if (chatgptTextOnly) err = operatorMessage("CHATGPT_TEXT_ONLY")
                else if (!followupAllowsImages(followupTarget)) err = operatorMessage("OUTBOUND_TEXT_ONLY")
                else addClipboard()
            },
            showModel = models.isNotEmpty() || !live.currentModel.isNullOrBlank(),
            modelSlot = {
                if (models.isNotEmpty() || !live.currentModel.isNullOrBlank()) {
                    val picked = models.firstOrNull { it.id == pickedModel }
                    Box {
                        Text(
                            modelChipLabel(models, pickedModel, paramValues, live.currentModel, live.currentValueMap),
                            color = MaterialTheme.colorScheme.onSurface,
                            fontSize = 13.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier
                                .clip(RoundedCornerShape(50))
                                .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
                                .clickable {
                                    modelPanel = "root"
                                    modelMenu = true
                                    if (models.isEmpty()) scope.launch { vm.refresh() }
                                }
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        )
                        DropdownMenu(expanded = modelMenu, onDismissRequest = { modelMenu = false; modelPanel = "root" }) {
                            if (modelPanel == "root") {
                                picked?.params?.forEach { param ->
                                    val value = paramValues[param.id] ?: param.defaultValue
                                    if (param.kind == "toggle") {
                                        DropdownMenuItem(
                                            text = { Text(param.label) },
                                            trailingIcon = {
                                                Text(if (value == "true") "开" else "关")
                                            },
                                            onClick = { paramValues = paramValues + (param.id to if (value == "true") "false" else "true") },
                                        )
                                    } else {
                                        val shown = param.options.firstOrNull { it.value == value }?.label ?: value
                                        DropdownMenuItem(
                                            text = { Text("${param.label}    $shown") },
                                            onClick = { modelPanel = param.id },
                                        )
                                    }
                                }
                                DropdownMenuItem(
                                    text = { Text("Model    ${picked?.label ?: currentModelTitle(models, live.currentModel, live.currentValueMap)}") },
                                    onClick = { modelPanel = "model" },
                                )
                            } else if (modelPanel == "model") {
                                DropdownMenuItem(text = { Text("返回") }, onClick = { modelPanel = "root" })
                                DropdownMenuItem(text = { Text(currentModelTitle(models, live.currentModel, live.currentValueMap)) }, onClick = { modelId = ""; paramValues = emptyMap(); modelPanel = "root" })
                                models.forEach { item ->
                                    DropdownMenuItem(text = { Text(item.label) }, onClick = { modelId = item.id; paramValues = emptyMap(); modelPanel = "root" })
                                }
                            } else {
                                val param = picked?.params?.firstOrNull { it.id == modelPanel }
                                DropdownMenuItem(text = { Text("返回") }, onClick = { modelPanel = "root" })
                                param?.options?.forEach { option ->
                                    DropdownMenuItem(text = { Text(option.label) }, onClick = {
                                        paramValues = paramValues + (param.id to option.value)
                                        modelPanel = "root"
                                    })
                                }
                            }
                        }
                    }
                }
            },
        )
    }
}

@Composable
fun DetailNotice(text: String) {
    val ink = StatusRed
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(ink.copy(alpha = 0.10f))
            .border(1.dp, ink.copy(alpha = 0.28f), RoundedCornerShape(10.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
    ) {
        Box(
            Modifier.padding(top = 1.dp).size(16.dp).clip(CircleShape).background(ink),
            contentAlignment = Alignment.Center,
        ) {
            Text("!", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold, lineHeight = 11.sp)
        }
        Text(text, color = ink, fontSize = 13.sp, lineHeight = 18.sp, modifier = Modifier.weight(1f))
    }
}

@Composable
fun BackToTopButton(
    down: Boolean = false,
    contentDescription: String = if (down) "跳到最底部" else "回到顶部",
    onClick: () -> Unit,
) {
    val ink = MaterialTheme.colorScheme.onSurface
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.94f),
        shadowElevation = 3.dp,
        modifier = Modifier.size(40.dp).semantics { this.contentDescription = contentDescription },
    ) {
        Box(
            Modifier.fillMaxSize().border(1.dp, MaterialTheme.colorScheme.outline, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Canvas(Modifier.size(14.dp)) {
                val stroke = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round)
                val mark = Path().apply {
                    if (down) {
                        moveTo(size.width * 0.18f, size.height * 0.38f)
                        lineTo(size.width * 0.5f, size.height * 0.68f)
                        lineTo(size.width * 0.82f, size.height * 0.38f)
                    } else {
                        moveTo(size.width * 0.18f, size.height * 0.62f)
                        lineTo(size.width * 0.5f, size.height * 0.32f)
                        lineTo(size.width * 0.82f, size.height * 0.62f)
                    }
                }
                drawPath(mark, ink, style = stroke)
            }
        }
    }
}

suspend fun LazyListState.animateScrollToListBottom() {
    val lastIndex = layoutInfo.totalItemsCount - 1
    if (lastIndex < 0) return
    animateScrollToItem(lastIndex)
    val item = layoutInfo.visibleItemsInfo.lastOrNull() ?: return
    if (item.index != lastIndex) return
    val delta = (item.offset + item.size) - layoutInfo.viewportEndOffset
    if (delta > 1) animateScrollBy(delta.toFloat())
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RunDetailScreen(vm: SessionVm, state: UiState, runId: String, onBack: () -> Unit, onOpenFile: (String) -> Unit = {}, onOpenChat: () -> Unit = {}) {
    var run by remember { mutableStateOf(state.board.runs.find { it.runId == runId } ?: state.board.hidden.find { it.runId == runId }) }
    val clockNow = rememberTickingNow(run?.let { it.isLive && (it.endedAt ?: 0L) <= 0L } == true)
    var err by remember { mutableStateOf<String?>(null) }
    var processFolds by remember(runId) { mutableStateOf<List<ChatItemDto.Process>>(emptyList()) }
    var showFollow by remember { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    val slot = run?.let { r -> state.workspaces.firstOrNull { it.machineId == r.machineId && it.workspaceRoot == r.workspaceRoot } }
    DisposableEffect(runId) {
        vm.setWatching(runId)
        onDispose {
            if (state.watchingId == runId) vm.setWatching(null)
            vm.clearUnreadHold(runId)
        }
    }
    fun adopt(fetched: RunDto) {
        run = coalesceFinalText(fetched, run)
    }
    suspend fun reloadRun() {
        try {
            adopt(vm.api().run(runId))
            vm.markOpened(runId)
            err = null
        } catch (e: Exception) {
            err = e.uiMessage()
        }
    }
    suspend fun reloadThread() {
        try {
            val pending = run?.latestPromptBody.orEmpty()
            processFolds = detailProcessFolds(vm.api().chat(runId), pending)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
        }
    }
    suspend fun reloadDetail() {
        reloadRun()
        reloadThread()
    }
    suspend fun refreshDetailBodyCatchup() {
        var previous = run?.finalText
        for ((attempt, delayMs) in DETAIL_BODY_CATCHUP_DELAYS_MS.withIndex()) {
            if (delayMs > 0L) delay(delayMs)
            reloadRun()
            val latest = run?.finalText
            if (!detailBodyCatchupShouldContinue(attempt, previous, latest)) {
                reloadThread()
                return
            }
            previous = latest
        }
        reloadThread()
    }
    LaunchedEffect(runId) {
        reloadDetail()
        val opened = run
        if (opened != null && !opened.isLive && !opened.hasFinalText) {
            refreshDetailBodyCatchup()
        }
        while (true) {
            if (vm.state.value.streamHealthy) {
                delay(1000)
                continue
            }
            delay(3000)
            reloadRun()
        }
    }
    val streamed = state.board.runs.find { it.runId == runId } ?: state.board.hidden.find { it.runId == runId }
    // 摘要每次变都会换掉上一笔对话请求，折里的文字就一直落不下来。进行中固定再拉，不跟 progress 走。
    LaunchedEffect(runId, streamed?.isLive == true) {
        val live = streamed?.isLive == true
        while (true) {
            reloadThread()
            if (!live) break
            delay(1_000)
        }
    }
    LaunchedEffect(streamed) {
        val next = streamed ?: return@LaunchedEffect
        val local = run
        adopt(next)
        if (state.watchingId == runId) vm.markOpened(runId)
        if (detailShouldReload(local, next)) {
            refreshDetailBodyCatchup()
        }
    }
    Scaffold(
        containerColor = LocalIosPalette.current.page,
        topBar = {
            Column(Modifier.statusBarsPadding()) {
                IosNavBar(
                    title = "详情",
                    leading = NavAction("‹ ${slot?.label ?: "舰队"}", onClick = onBack),
                    trailing = listOf(
                        NavAction("续聊", enabled = slot?.canFollowupInject == true && run?.canFollowup == true) { showFollow = true },
                    ),
                )
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
        bottomBar = bar@{
            val r = run ?: return@bar
            Column(
                Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surface)
                    .navigationBarsPadding(),
            ) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
                DetailActionBar(
                chat = onOpenChat,
                cancel = if (r.isLive) {
                    {
                        scope.launch {
                            runCatching { vm.api().cancel(runId) }
                            runCatching { adopt(vm.api().run(runId)) }
                            vm.refresh()
                        }
                    }
                } else null,
                copy = {
                    val cm = ctx.getSystemService(ClipboardManager::class.java)
                    cm.setPrimaryClip(ClipData.newPlainText("finalText", r.finalText ?: ""))
                    copied = true
                    scope.launch {
                        delay(1500)
                        copied = false
                    }
                },
                copied = copied,
                unread = if (vm.canMarkUnread(r)) ({ vm.markUnread(runId, hold = true) }) else null,
                hide = if (r.isArchived) {
                    {
                        vm.hideLocal(runId, false, r)
                        scope.launch {
                            try {
                                val next = vm.api().unarchive(runId)
                                vm.hideLocal(runId, false, next)
                                vm.refresh()
                                run = next
                            } catch (_: Exception) {
                                vm.revertHide(runId)
                            }
                        }
                    }
                } else if (r.showsArchive) {
                    {
                        vm.hideLocal(runId, true, r)
                        scope.launch {
                            try {
                                val next = vm.api().archive(runId)
                                vm.hideLocal(runId, true, next)
                                vm.refresh()
                            } catch (e: Exception) {
                                vm.revertHide(runId)
                                if (e is kotlinx.coroutines.CancellationException) throw e
                                err = hideError((e as? RelayException)?.code ?: "")
                            }
                        }
                    }
                } else null,
                hideTitle = if (r.isArchived) "取消隐藏" else "隐藏",
            )
            }
        },
    ) { pad ->
        val detailListState = rememberLazyListState()
        val showBackToTop = detailListState.firstVisibleItemIndex > 0 || detailListState.firstVisibleItemScrollOffset > 0
        var promptExpanded by remember(run?.latestPromptBody) { mutableStateOf(false) }
        Box(Modifier.padding(pad).fillMaxSize()) {
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    try {
                        reloadDetail()
                    } finally {
                        refreshing = false
                    }
                }
            },
            modifier = Modifier.fillMaxSize(),
        ) {
        LazyColumn(Modifier.fillMaxSize().padding(16.dp), state = detailListState) {
            val r = run
            if (r == null) {
                item { err?.let { DetailNotice(it) } ?: CircularProgressIndicator() }
            } else {
                item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        taskStatusLine(r),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = when {
                            r.pendingAsk != null -> StatusRed
                            r.isLive -> StatusBlue
                            else -> MaterialTheme.colorScheme.onSurfaceVariant
                        },
                        modifier = Modifier.weight(1f),
                    )
                    boardCardClock(r.updatedAt, r.activityAt, r.status, r.pendingAsk != null, clockNow, r.startedAt, r.endedAt)?.let { elapsed ->
                        Text(elapsed, fontSize = 12.sp, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                val ws = r.let { runDto -> state.workspaces.firstOrNull { it.machineId == runDto.machineId && it.workspaceRoot == runDto.workspaceRoot } }
                Text(
                    "${ws?.machineName.orEmpty()} · ${ws?.label ?: r.workspaceRoot}",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                err?.let { DetailNotice(it) }
                r.displayError?.let { DetailNotice(operatorMessage(it)) }
                if (slot?.canDispatch == false && r.displayError != "CDP_NOT_READY") DetailNotice(operatorMessage("CDP_NOT_READY"))
                }
                if (r.latestPromptBody.isNotBlank()) {
                    item(key = "gap-before-prompt") { Spacer(Modifier.height(12.dp)) }
                    detailPromptItems(
                        label = "最近",
                        text = r.latestPromptBody,
                        expanded = promptExpanded,
                        onToggle = { promptExpanded = !promptExpanded },
                    )
                }
                processFolds.forEachIndexed { i, fold ->
                    item(key = "gap-fold-$i") { Spacer(Modifier.height(12.dp)) }
                    item(key = "fold-$i") { ProcessFold(fold) }
                }
                item(key = "gap-before-reply") { Spacer(Modifier.height(12.dp)) }
                detailReplyItems(detailVisibleReply(r.isLive, r.finalText), r.isLive, onOpenFile)
                r.pendingAsk?.let { ask ->
                    item(key = "gap-before-ask") { Spacer(Modifier.height(12.dp)) }
                    item(key = "ask-$runId") { AskBlock(vm, runId, ask) { runCatching { adopt(vm.api().run(runId)) } } }
                }
                item(key = "gap-before-queues") { Spacer(Modifier.height(12.dp)) }
                item {
                if (r.heldOutbound.isNotEmpty()) {
                    Column(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp)).padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text("等待打进 Composer", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        r.heldOutbound.forEach { Text(outboundQueueLabel(it.prompt, it.attachmentIds.size), fontSize = 13.sp) }
                    }
                }
                if (r.queuedOutbound.isNotEmpty()) {
                    Column(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surface).border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp)).padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text("${r.queuedOutbound.size} 条还在排队", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        r.queuedOutbound.forEach { Text(outboundQueueLabel(it.prompt, it.attachmentIds.size), fontSize = 13.sp) }
                    }
                }
                if (r.showsRetry) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        BarButton("重试", filled = true, compact = true, enabled = slot?.canDispatch == true, onClick = {
                            scope.launch {
                                try {
                                    vm.api().retry(runId)
                                    err = null
                                    runCatching { adopt(vm.api().run(runId)) }
                                    vm.refresh()
                                } catch (e: Exception) {
                                    err = e.uiMessage()
                                }
                            }
                        })
                    }
                }
                }
            }
        }
        }
        AnimatedVisibility(
            visible = showBackToTop,
            enter = fadeIn() + scaleIn(initialScale = 0.86f),
            exit = fadeOut() + scaleOut(targetScale = 0.86f),
            modifier = Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = 16.dp),
        ) {
            BackToTopButton {
                scope.launch { detailListState.animateScrollToItem(0) }
            }
        }
        }
    }
    if (showFollow) {
        slot?.let { ws ->
            DispatchModal(
                vm = vm,
                workspace = ws,
                followupRunId = runId,
                onSent = {
                    showFollow = false
                    val posted = vm.state.value.board.runs.find { it.runId == runId }
                        ?: vm.state.value.board.hidden.find { it.runId == runId }
                    if (posted != null) adopt(posted)
                },
                onDismiss = { showFollow = false },
            )
        }
    }
}

@Composable
fun rememberMarkdownSafeMaxDp(): Float {
    val density = LocalDensity.current.density
    val screenH = LocalConfiguration.current.screenHeightDp.toFloat()
    return markdownSafeMaxHeight(density, screenH)
}

@Composable
fun MarkdownFade(color: Color, visible: Boolean) {
    if (!visible) return
    Box(
        Modifier.fillMaxWidth().height(28.dp)
            .background(Brush.verticalGradient(listOf(color.copy(alpha = 0f), color))),
    )
}

@Composable
fun DetailPromptCard(label: String, text: String) {
    var expanded by remember(text) { mutableStateOf(false) }
    val preview = remember(text) { MarkdownBlocks.collapsedPlainPreview(text) }
    val bubble = LocalIosPalette.current.secondary
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(bubble).padding(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(label, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.weight(1f))
            if (preview.overflows) BarButton(markdownToggleLabel(expanded), compact = true) { expanded = !expanded }
        }
        Spacer(Modifier.height(8.dp))
        if (!expanded) {
            CollapsedPlainPreview(preview.text)
        } else {
            MarkdownBlockColumn(MarkdownBlocks.parse(text))
        }
    }
}

@Composable
fun DetailReplyBlock(text: String?, isLive: Boolean, onOpenFile: (String) -> Unit = {}) {
    if (!text.isNullOrEmpty()) {
        MarkdownDocument(text, onWorkspaceFile = onOpenFile)
    } else {
        Text(if (isLive) "还没有终态正文" else "没有正文", color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f))
    }
}

@Composable
fun AskBlock(vm: SessionVm, runId: String, ask: PendingAskDto, onDone: suspend () -> Unit) {
    val scope = rememberCoroutineScope()
    var optionId by remember { mutableStateOf<String?>(null) }
    var pickedByQuestion by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var freeformText by remember { mutableStateOf("") }
    var freeformByQuestion by remember { mutableStateOf<Map<String, String>>(emptyMap()) }
    var busy by remember { mutableStateOf<String?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    val plan = isPlanAsk(ask)
    val canContinue = continueAllowed(ask)
    val typed = freeformText.trim()
    Box(
        Modifier.fillMaxWidth().height(IntrinsicSize.Min)
            .clip(RoundedCornerShape(12.dp))
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp)),
    ) {
        Box(
            Modifier.align(Alignment.CenterStart).padding(vertical = 10.dp, horizontal = 4.dp)
                .width(4.dp).fillMaxHeight().clip(RoundedCornerShape(1.5.dp))
                .background(if (plan) LocalIosPalette.current.orange else AskBlue),
        )
        Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (plan) {
                Text("计划", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                Text(ask.questions.firstOrNull()?.prompt.orEmpty())
                val overview = ask.questions.firstOrNull()?.options?.firstOrNull()?.text
                if (!overview.isNullOrEmpty() && overview != "Build") {
                    val overviewBlocks = remember(overview) { MarkdownBlocks.parse(overview) }
                    MarkdownBlockColumn(overviewBlocks)
                }
                err?.let { Text(it, color = StatusRed) }
                if (canContinue) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    BarButton(
                        if (busy == "continue") "Building..." else "Build",
                        filled = true,
                        compact = true,
                        enabled = busy == null,
                        fillColor = LocalIosPalette.current.orange,
                        textColor = Color(0xFF1A1A1A),
                        onClick = click@{
                    val q = ask.questions.firstOrNull() ?: return@click
                    val opt = q.options.firstOrNull() ?: return@click
                    busy = "continue"
                    scope.launch {
                        try {
                            val body = JSONObject()
                                .put("request_id", ask.requestId)
                                .put("action", "continue")
                                .put("answers", JSONArray().put(JSONObject().put("question_id", q.id).put("option_ids", JSONArray().put(opt.id))))
                            vm.api().answer(runId, body)
                            onDone()
                        } catch (e: Exception) {
                            err = e.uiMessage()
                            busy = null
                        }
                    }
                })
                }
                }
            } else {
                Text("提问", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                ask.questions.forEach { q ->
                    Text(q.prompt)
                    if (!canContinue) return@forEach
                    val rows = visibleAskOptions(q.options)
                    rows.forEach { o ->
                        val selected = if (ask.questions.size > 1) pickedByQuestion[q.id] == o.id else optionId == o.id
                        Column(Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                            Row(
                                Modifier.fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(if (selected) AccentBlue.copy(alpha = 0.10f) else Color.Transparent)
                                    .border(1.dp, if (selected) AccentBlue else MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp))
                                    .clickable(enabled = busy == null) {
                                        if (ask.questions.size > 1) {
                                            pickedByQuestion = pickedByQuestion + (q.id to o.id)
                                            if (o.freeform != true) freeformByQuestion = freeformByQuestion + (q.id to "")
                                        } else {
                                            optionId = o.id
                                            if (o.freeform != true) freeformText = ""
                                        }
                                    }
                                    .padding(horizontal = 10.dp, vertical = 8.dp)
                                    .heightIn(min = 36.dp),
                            ) {
                                Text(o.label.ifEmpty { o.id.uppercase() }, color = MaterialTheme.colorScheme.onSurfaceVariant, fontFamily = FontFamily.Monospace)
                                Spacer(Modifier.width(8.dp))
                                Text(if (o.freeform == true) "Other..." else askOptionBody(o.label, o.text))
                            }
                            if (selected && o.freeform == true) {
                                val note = if (ask.questions.size > 1) freeformByQuestion[q.id].orEmpty() else freeformText
                                IosTextField(
                                    value = note,
                                    onValueChange = {
                                        if (ask.questions.size > 1) freeformByQuestion = freeformByQuestion + (q.id to it)
                                        else freeformText = it
                                    },
                                    placeholder = "Other...",
                                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp).heightIn(min = 36.dp),
                                    minLines = 1,
                                    maxLines = 6,
                                    readOnly = busy != null,
                                )
                            }
                        }
                    }
                }
                if (!canContinue) {
                    Text(
                        "多题请到 Cursor 里逐题作答。这里的选项会串在一起，不能代为选择。",
                        color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.6f),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                err?.let { Text(it, color = StatusRed) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    BarButton(if (busy == "skip") "Skipping..." else "Skip", compact = true, enabled = busy == null, onClick = {
                        busy = "skip"
                        scope.launch {
                            try {
                                vm.api().answer(runId, JSONObject().put("request_id", ask.requestId).put("action", "skip"))
                                onDone()
                            } catch (e: Exception) {
                                err = e.uiMessage()
                            }
                            busy = null
                        }
                    })
                    if (canContinue) {
                    val rows = visibleAskOptions(ask.questions.firstOrNull()?.options.orEmpty())
                    val pickedFreeform = isFreeformAskOption(rows, optionId)
                    val multiReady = ask.questions.size > 1 && ask.questions.all { q ->
                        val id = pickedByQuestion[q.id]
                        if (id.isNullOrEmpty()) return@all false
                        if (!isFreeformAskOption(visibleAskOptions(q.options), id)) return@all true
                        !freeformByQuestion[q.id].isNullOrBlank()
                    }
                    BarButton(if (busy == "continue" || busy == "freeform") "Continuing..." else "Continue", filled = true, compact = true, enabled = (if (ask.questions.size > 1) multiReady else if (pickedFreeform) typed.isNotEmpty() else optionId != null) && busy == null, onClick = click@{
                        val q = ask.questions.firstOrNull() ?: return@click
                        val sendFreeform = ask.questions.size == 1 && pickedFreeform
                        if (sendFreeform && typed.isEmpty()) return@click
                        busy = if (sendFreeform) "freeform" else "continue"
                        scope.launch {
                            try {
                                val body = JSONObject().put("request_id", ask.requestId)
                                if (sendFreeform) {
                                    body.put("action", "freeform").put("text", typed).put("answers", JSONArray())
                                } else if (ask.questions.size > 1) {
                                    val answers = JSONArray()
                                    ask.questions.forEach { question ->
                                        val id = pickedByQuestion[question.id]
                                        val item = JSONObject().put("question_id", question.id).put("option_ids", JSONArray().put(id))
                                        if (isFreeformAskOption(visibleAskOptions(question.options), id)) {
                                            item.put("text", freeformByQuestion[question.id].orEmpty().trim())
                                        }
                                        answers.put(item)
                                    }
                                    body.put("action", "continue").put("answers", answers)
                                } else {
                                    val oid = optionId ?: return@launch
                                    body.put("action", "continue")
                                        .put("answers", JSONArray().put(JSONObject().put("question_id", q.id).put("option_ids", JSONArray().put(oid))))
                                }
                                vm.api().answer(runId, body)
                                onDone()
                            } catch (e: Exception) {
                                err = e.uiMessage()
                            }
                            busy = null
                        }
                    })
                    }
                }
            }
        }
    }
}

internal class MermaidBridge(private val web: WebView, private val holder: MarkdownHolder) {
    @JavascriptInterface
    fun done() {
        web.post {
            web.evaluateJavascript(MarkdownHtml.viewportSizeJs(holder.viewportPx, holder.scrollable), null)
            web.evaluateJavascript(MarkdownHtml.MEASURE_JS) { raw ->
                val h = raw?.trim('"')?.toFloatOrNull() ?: return@evaluateJavascript
                holder.onHeight(maxOf(h, 1f))
            }
        }
    }
}

internal class MarkdownHolder {
    var lastKey = ""
    var onHeight: (Float) -> Unit = {}
    var onWorkspaceFile: ((String) -> Unit)? = null
    var scrollable = false
    var viewportPx = 0
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatHistoryScreen(vm: SessionVm, runId: String, onBack: () -> Unit) {
    var page by remember(runId) { mutableStateOf<ChatPageDto?>(null) }
    var err by remember(runId) { mutableStateOf<String?>(null) }
    var refreshing by remember(runId) { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    suspend fun reload() {
        try {
            page = vm.api().chat(runId, turns = "all")
            err = null
        } catch (e: Exception) {
            err = e.uiMessage()
            if (page == null) page = ChatPageDto(emptyList(), null)
        }
    }
    val ui by vm.state.collectAsState()
    val watched = ui.board.runs.firstOrNull { it.runId == runId } ?: ui.board.hidden.firstOrNull { it.runId == runId }
    LaunchedEffect(runId, watched?.status, watched?.hasFinalText, watched?.alertPrompt, watched?.progress) {
        reload()
    }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column(Modifier.statusBarsPadding()) {
                IosNavBar(title = "对话记录", leading = NavAction("关闭") { onBack() })
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
    ) { pad ->
        val listState = rememberLazyListState()
        val jumpToBottomVisible by remember {
            derivedStateOf {
                val info = listState.layoutInfo
                val last = info.visibleItemsInfo.lastOrNull()
                showJumpToBottom(
                    totalItems = info.totalItemsCount,
                    viewportEnd = info.viewportEndOffset,
                    lastVisibleIndex = last?.index,
                    lastVisibleOffset = last?.offset,
                    lastVisibleSize = last?.size,
                )
            }
        }
        Box(Modifier.padding(pad).fillMaxSize()) {
        PullToRefreshBox(
            isRefreshing = refreshing,
            onRefresh = {
                scope.launch {
                    refreshing = true
                    try {
                        reload()
                    } finally {
                        refreshing = false
                    }
                }
            },
            modifier = Modifier.fillMaxSize(),
        ) {
        val rows = page?.let { chatRows(it, watched?.latestPromptBody.orEmpty()) }
        if (rows == null && err == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else {
        val expandedTurns = remember { mutableStateMapOf<String, Boolean>() }
        LazyColumn(
            Modifier.fillMaxSize().padding(16.dp),
            state = listState,
        ) {
            err?.let { item { Text(it, color = StatusRed) } }
            if (rows.isNullOrEmpty() && err == null) {
                item {
                    Text(
                        "还没有对话",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.fillMaxWidth().padding(vertical = 32.dp),
                    )
                }
            } else {
                chatHistoryMarkdownRows(rows.orEmpty(), expandedTurns)
            }
        }
        }
        }
        AnimatedVisibility(
            visible = jumpToBottomVisible,
            enter = fadeIn() + scaleIn(initialScale = 0.86f),
            exit = fadeOut() + scaleOut(targetScale = 0.86f),
            modifier = Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = 16.dp),
        ) {
            BackToTopButton(down = true) {
                scope.launch { listState.animateScrollToListBottom() }
            }
        }
        }
    }
}

fun chatRows(page: ChatPageDto, pending: String): List<ChatItemDto> = chatDisplayItems(page, pending)

@Composable
fun DetailThread(items: List<ChatItemDto>) {
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        items.forEach { item ->
            when (item) {
                is ChatItemDto.Line -> ChatTurnBubble(ChatTurnDto(item.role, item.text))
                is ChatItemDto.Notice -> Text(
                    item.text,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 12.sp,
                )
                is ChatItemDto.Process -> ProcessFold(item)
            }
        }
    }
}

@Composable
fun ProcessFold(item: ChatItemDto.Process) {
    var open by remember { mutableStateOf(false) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().clickable { open = !open },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(if (open) "▾" else "▸", fontSize = 12.sp, color = muted)
            Text(item.label, fontSize = 12.sp, color = muted)
        }
        if (open) {
            Column(Modifier.padding(start = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                item.steps.forEach { step ->
                    when (step) {
                        is ChatStepDto.Thought -> Text(step.text, fontSize = 12.sp, color = muted, lineHeight = 18.sp)
                        is ChatStepDto.Tool -> {
                            val times = if (step.count > 1) " × ${step.count}" else ""
                            Text("${step.summary}$times", fontSize = 12.sp, fontFamily = FontFamily.Monospace, color = MaterialTheme.colorScheme.onSurface)
                        }
                        is ChatStepDto.FileEdit -> Text("已编辑 ${step.name}", fontSize = 12.sp, color = muted)
                        is ChatStepDto.Subagent -> {
                            val title = if (step.title.isBlank()) "" else " · ${step.title}"
                            Text("子代理 ${step.status}$title", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurface)
                            if (step.text.isNotBlank()) Text(step.text, fontSize = 12.sp, color = muted, lineHeight = 18.sp)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ChatTurnBubble(turn: ChatTurnDto, onWorkspaceFile: ((String) -> Unit)? = null) {
    var expanded by remember(turn.text) { mutableStateOf(false) }
    val preview = remember(turn.text) { MarkdownBlocks.collapsedPlainPreview(turn.text) }
    val user = turn.role == "user"
    ChatTurnShell(user = user, first = true, last = true) {
        if (!expanded) {
            CollapsedPlainPreview(preview.text)
        } else {
            MarkdownBlockColumn(MarkdownBlocks.parse(turn.text), onWorkspaceFile = onWorkspaceFile)
        }
        if (preview.overflows) MarkdownToggle(expanded) { expanded = !expanded }
    }
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkspaceFileScreen(
    vm: SessionVm,
    runId: String,
    path: String,
    onBack: () -> Unit,
    onOpenFile: (String) -> Unit,
) {
    var file by remember(path) { mutableStateOf<WorkspaceFileDto?>(null) }
    var err by remember(path) { mutableStateOf<String?>(null) }
    LaunchedEffect(runId, path) {
        err = null
        file = null
        try {
            file = vm.api().workspaceFile(runId, path)
        } catch (e: Exception) {
            err = e.uiMessage()
        }
    }
    val title = file?.name ?: path.substringAfterLast('/').substringAfterLast('\\')
    val markdown = (file?.mime == "text/markdown") || title.endsWith(".md", true) || title.endsWith(".markdown", true)
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column(Modifier.statusBarsPadding()) {
                IosNavBar(title = title, leading = NavAction("返回") { onBack() })
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
    ) { pad ->
        LazyColumn(Modifier.padding(pad).padding(16.dp)) {
            err?.let { item { Text(it, color = StatusRed) } }
            val body = file
            if (body == null && err == null) item { CircularProgressIndicator() }
            else if (body != null) {
                if (markdown) workspaceMarkdownItems(body.text, onOpenFile)
                else item { Text(body.text, fontFamily = FontFamily.Monospace, fontSize = 13.sp) }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SettingsScreen(vm: SessionVm, onBack: () -> Unit) {
    val state by vm.state.collectAsState()
    val theme by vm.theme.collectAsState()
    val fontScale by vm.fontScale.collectAsState()
    var editing by remember { mutableStateOf<PromptSnippet?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { vm.loadSnippets() }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            Column(Modifier.statusBarsPadding()) {
                IosNavBar("设置", leading = NavAction("‹ 舰队", onClick = onBack))
                HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            }
        },
    ) { pad ->
        Column(Modifier.padding(pad).verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            GroupedSection("外观") {
                Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    BarButton("黑夜", modifier = Modifier.weight(1f), filled = theme == "dark", compact = true, expand = true) { vm.setAppearanceTheme("dark") }
                    BarButton("明亮", modifier = Modifier.weight(1f), filled = theme == "light", compact = true, expand = true) { vm.setAppearanceTheme("light") }
                }
            }
            GroupedSection("字号") {
                Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    BarButton("正常", modifier = Modifier.weight(1f), filled = fontScale == "normal", compact = true, expand = true) { vm.setAppearanceFontScale("normal") }
                    BarButton("大", modifier = Modifier.weight(1f), filled = fontScale == "large", compact = true, expand = true) { vm.setAppearanceFontScale("large") }
                    BarButton("超大", modifier = Modifier.weight(1f), filled = fontScale == "xlarge", compact = true, expand = true) { vm.setAppearanceFontScale("xlarge") }
                }
            }
            GroupedSection("快捷提示词") {
                state.lastError?.let {
                    Text(it, color = StatusRed, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(16.dp))
                    GroupedDivider()
                }
                if (state.snippets.isEmpty()) {
                    Text("还没有快捷提示词，请在中台添加", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                } else {
                    FlowRow(
                        Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        state.snippets.forEach { snippet ->
                            androidx.compose.runtime.key(snippet.id) {
                                Box {
                                    BarButton(snippet.title, compact = true) { editing = snippet }
                                    Text(
                                        "×",
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        fontSize = 10.sp,
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .offset(x = 4.dp, y = (-4).dp)
                                            .clip(CircleShape)
                                            .background(MaterialTheme.colorScheme.surface)
                                            .border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.18f), CircleShape)
                                            .clickable {
                                                scope.launch {
                                                    vm.saveSnippets(state.snippets.filter { it.id != snippet.id })
                                                }
                                            }
                                            .padding(horizontal = 4.dp, vertical = 1.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    editing?.let { snippet ->
        SnippetEditSheet(
            snippet = snippet,
            onSave = { next ->
                vm.saveSnippets(state.snippets.map { if (it.id == next.id) next else it })
            },
            onDismiss = { editing = null },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SnippetEditSheet(
    snippet: PromptSnippet,
    onSave: suspend (PromptSnippet) -> Unit,
    onDismiss: () -> Unit,
) {
    var title by remember { mutableStateOf(snippet.title) }
    var body by remember { mutableStateOf(snippet.body) }
    var busy by remember { mutableStateOf(false) }
    var rowError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    ModalBottomSheet(
        onDismissRequest = { if (!busy) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background,
    ) {
        Column(Modifier.navigationBarsPadding().imePadding()) {
            IosNavBar(
                title = "编辑快捷提示词",
                leading = NavAction("取消", enabled = !busy, onClick = onDismiss),
                trailing = listOf(NavAction(if (busy) "保存中…" else "保存", enabled = !busy) {
                    if (busy) return@NavAction
                    busy = true
                    scope.launch {
                        try {
                            onSave(snippet.copy(title = title, body = body))
                            rowError = null
                            busy = false
                            onDismiss()
                        } catch (e: Exception) {
                            rowError = e.uiMessage()
                            busy = false
                        }
                    }
                }),
            )
            HorizontalDivider(color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                IosTextField(title, { title = it }, "标题", Modifier.fillMaxWidth())
                IosTextField(body, { body = it }, "提示词", Modifier.fillMaxWidth().height(140.dp), minLines = 4, maxLines = 10)
                rowError?.let { Text(it, color = StatusRed, style = MaterialTheme.typography.bodySmall) }
            }
        }
    }
}

private fun Exception.uiMessage(): String? {
    if (this is kotlinx.coroutines.CancellationException) throw this
    return presentFailure(message)
}

fun taskStatusLine(run: RunDto): String = when {
    run.pendingAsk != null && run.status == "running" -> "待处理"
    run.heldOutbound.isNotEmpty() -> "等待打进 Composer"
    run.queuedOutbound.isNotEmpty() -> "队列 ${run.queuedOutbound.size}"
    run.status == "binding" -> "正在接上这次对话"
    run.status == "dispatched" || run.status == "created" -> "已写好，等这台电脑发出"
    run.status == "queued" -> "排队中"
    else -> statusLabel(run.status)
}

fun statusLabel(status: String) = when (status) {
    "queued" -> "排队中"
    "dispatched" -> "已派发"
    "binding" -> "绑定中"
    "running" -> "运行中"
    "completed" -> "已完成"
    "cancelled" -> "已取消"
    "aborted" -> "已中止"
    "error", "unknown" -> "异常"
    else -> status
}
