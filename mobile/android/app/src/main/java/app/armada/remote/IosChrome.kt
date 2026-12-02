package app.armada.remote

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.inputmethod.BaseInputConnection
import android.widget.EditText
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

data class IosPalette(
    val accent: Color,
    val onAccent: Color,
    val green: Color,
    val red: Color,
    val blue: Color,
    val gray: Color,
    val orange: Color,
    val page: Color,
    val grouped: Color,
    val cell: Color,
    val secondary: Color,
    val foreground: Color,
    val border: Color,
    val ask: Color,
)

fun iosPalette(dark: Boolean): IosPalette {
    val a = iosPaletteArgb(dark)
    fun c(v: Long) = Color(v)
    return IosPalette(
        accent = c(a.accent),
        onAccent = c(a.onAccent),
        green = c(a.green),
        red = c(a.red),
        blue = c(a.blue),
        gray = c(a.gray),
        orange = c(a.orange),
        page = c(a.page),
        grouped = c(a.grouped),
        cell = c(a.cell),
        secondary = c(a.secondary),
        foreground = c(a.foreground),
        border = c(a.border),
        ask = c(a.ask),
    )
}

val LocalIosPalette = compositionLocalOf { iosPalette(true) }
val LocalIosFill = compositionLocalOf { Color(0x51787880) }

val AccentBlue: Color @Composable get() = LocalIosPalette.current.accent
val OnAccent: Color @Composable get() = LocalIosPalette.current.onAccent
val AskBlue: Color @Composable get() = LocalIosPalette.current.ask
val StatusGreen: Color @Composable get() = LocalIosPalette.current.green
val StatusRed: Color @Composable get() = LocalIosPalette.current.red
val StatusBlue: Color @Composable get() = LocalIosPalette.current.blue
val StatusGray: Color @Composable get() = LocalIosPalette.current.gray
val StatusOrange: Color @Composable get() = LocalIosPalette.current.orange

fun iosFill(dark: Boolean) = Color(iosPaletteArgb(dark).secondary)

fun armadaColorScheme(dark: Boolean): androidx.compose.material3.ColorScheme {
    val p = iosPalette(dark)
    return if (dark) {
        darkColorScheme(
            primary = p.accent,
            onPrimary = p.onAccent,
            secondary = p.secondary,
            onSecondary = p.foreground,
            tertiary = p.ask,
            background = p.page,
            onBackground = p.foreground,
            surface = p.cell,
            onSurface = p.foreground,
            surfaceVariant = p.secondary,
            onSurfaceVariant = p.gray,
            outline = p.border,
            error = p.red,
        )
    } else {
        lightColorScheme(
            primary = p.accent,
            onPrimary = p.onAccent,
            secondary = p.secondary,
            onSecondary = p.foreground,
            tertiary = p.ask,
            background = p.page,
            onBackground = p.foreground,
            surface = p.cell,
            onSurface = p.foreground,
            surfaceVariant = p.secondary,
            onSurfaceVariant = p.gray,
            outline = p.border,
            error = p.red,
        )
    }
}

@Composable
fun statusColor(status: String) = when (statusTint(status)) {
    "green" -> StatusGreen
    "blue" -> StatusBlue
    "red" -> StatusRed
    "gray" -> StatusGray
    else -> StatusOrange
}

data class NavAction(val title: String, val enabled: Boolean = true, val onClick: () -> Unit)

data class SwipeAction(val label: String, val color: Color, val onClick: () -> Unit)

enum class IosIcon { Mic, Stop, ArrowUp, Copy, Unread, Eye, EyeSlash, Check, Hourglass, Photo, Paperclip, Chat, Cancel }

@Composable
fun IosNavBar(
    title: String,
    leading: NavAction? = null,
    trailing: List<NavAction> = emptyList(),
    largeTitle: Boolean = false,
) {
    Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background)) {
        Layout(
            modifier = Modifier.fillMaxWidth().height(46.dp).padding(horizontal = 8.dp),
            content = {
                Box(contentAlignment = Alignment.CenterStart) {
                    if (leading != null) NavBarLabel(leading)
                }
                if (!largeTitle) {
                    Text(
                        title,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold, fontSize = 16.sp),
                        maxLines = 1,
                        softWrap = false,
                        overflow = TextOverflow.Ellipsis,
                        textAlign = TextAlign.Center,
                    )
                } else {
                    Spacer(Modifier.size(0.dp))
                }
                Row(horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                    trailing.forEach { NavBarLabel(it) }
                }
            },
        ) { measurables, constraints ->
            val height = constraints.maxHeight
            val loose = constraints.copy(minWidth = 0, minHeight = 0, maxHeight = height)
            val titleFloor = constraints.maxWidth / 4
            val sideCap = ((constraints.maxWidth - titleFloor) / 2).coerceAtLeast(0)
            val leadingPlaceable = measurables[0].measure(loose.copy(maxWidth = sideCap))
            val trailingPlaceable = measurables[2].measure(loose.copy(maxWidth = sideCap))
            val side = maxOf(leadingPlaceable.width, trailingPlaceable.width)
            val titlePlaceable = measurables[1].measure(loose.copy(maxWidth = (constraints.maxWidth - side * 2).coerceAtLeast(0)))
            layout(constraints.maxWidth, height) {
                leadingPlaceable.placeRelative(0, (height - leadingPlaceable.height) / 2)
                trailingPlaceable.placeRelative(constraints.maxWidth - trailingPlaceable.width, (height - trailingPlaceable.height) / 2)
                titlePlaceable.placeRelative((constraints.maxWidth - titlePlaceable.width) / 2, (height - titlePlaceable.height) / 2)
            }
        }
        if (largeTitle) {
            Text(
                title,
                color = MaterialTheme.colorScheme.onSurface,
                fontSize = 22.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun NavBarLabel(action: NavAction) {
    Text(
        action.title,
        color = if (action.enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.38f),
        modifier = Modifier
            .clickable(enabled = action.enabled, onClick = action.onClick)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
    )
}

@Composable
fun GroupedSection(
    header: String? = null,
    modifier: Modifier = Modifier,
    headerLeading: @Composable (() -> Unit)? = null,
    headerTrailing: @Composable (() -> Unit)? = null,
    footer: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (header != null || headerLeading != null || headerTrailing != null) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                headerLeading?.invoke()
                if (header != null) {
                    Text(
                        header,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f),
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                headerTrailing?.invoke()
            }
        }
        Column(
            Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(MaterialTheme.colorScheme.surface)
                .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp)),
            content = content,
        )
        if (footer != null) {
            Text(
                footer,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
            )
        }
    }
}

@Composable
fun GroupedDivider() {
    HorizontalDivider(
        Modifier.padding(start = 16.dp),
        color = MaterialTheme.colorScheme.outline,
    )
}

@Composable
fun IosTextField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    minLines: Int = 1,
    maxLines: Int = 8,
    readOnly: Boolean = false,
) {
    val style = TextStyle(
        color = MaterialTheme.colorScheme.onSurface,
        fontSize = 14.sp,
        lineHeight = 20.sp,
    )
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier,
        enabled = !readOnly,
        textStyle = style,
        minLines = minLines,
        maxLines = maxLines,
        cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) {
                    Text(placeholder, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 14.sp)
                }
                inner()
            }
        },
    )
}

@Composable
fun BarButton(
    text: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    filled: Boolean = false,
    danger: Boolean = false,
    compact: Boolean = false,
    expand: Boolean = false,
    fillColor: Color? = null,
    textColor: Color? = null,
    onClick: () -> Unit,
) {
    val fg = textColor ?: when {
        danger -> Color.White
        filled -> OnAccent
        else -> MaterialTheme.colorScheme.onSurface
    }
    val bg = fillColor ?: when {
        danger -> StatusRed
        filled -> AccentBlue
        else -> LocalIosFill.current
    }
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier
            .then(if (expand) Modifier.fillMaxWidth() else Modifier)
            .heightIn(min = if (compact) 32.dp else 36.dp)
            .alpha(if (enabled) 1f else 0.4f)
            .clip(shape)
            .background(bg)
            .then(
                if (!filled && !danger) Modifier.border(1.dp, MaterialTheme.colorScheme.outline, shape)
                else Modifier,
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = if (compact) 12.dp else 14.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, color = fg, style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold), maxLines = 1)
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ComposerBar(
    value: String,
    onValueChange: (String) -> Unit,
    sending: Boolean,
    listening: Boolean,
    canSend: Boolean,
    enabledMic: Boolean,
    onMic: () -> Unit,
    onSend: () -> Unit,
    photoVisible: Boolean = false,
    photoEnabled: Boolean = true,
    onPhoto: () -> Unit = {},
    onPhotoLong: (() -> Unit)? = null,
    onPasteImage: (() -> Boolean)? = null,
    showModel: Boolean = false,
    modelSlot: @Composable () -> Unit = {},
) {
    val shape = RoundedCornerShape(24.dp)
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .clip(shape)
            .background(LocalIosFill.current)
            .border(1.dp, MaterialTheme.colorScheme.outline, shape)
            .padding(start = 16.dp, end = 10.dp, top = 14.dp, bottom = 8.dp),
    ) {
        ComposerTextField(
            value = value,
            onValueChange = onValueChange,
            enabled = !listening && !sending,
            onPasteImage = onPasteImage,
            modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp, max = 160.dp),
        )
        Row(
            Modifier.fillMaxWidth().padding(top = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier
                    .size(36.dp)
                    .alpha(if (enabledMic) 1f else 0.4f)
                    .clickable(enabled = enabledMic, onClick = onMic),
                contentAlignment = Alignment.Center,
            ) {
                IosGlyph(if (listening) IosIcon.Stop else IosIcon.Mic, Modifier.size(22.dp), MaterialTheme.colorScheme.onSurface)
            }
            Box(Modifier.weight(1f).padding(start = 4.dp)) {
                if (showModel) modelSlot()
            }
            if (photoVisible) {
                Box(
                    Modifier
                        .size(36.dp)
                        .alpha(if (photoEnabled) 1f else 0.4f)
                        .combinedClickable(
                            onClick = { onPhoto() },
                            onLongClick = { onPhotoLong?.invoke() },
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    IosGlyph(IosIcon.Paperclip, Modifier.size(20.dp), MaterialTheme.colorScheme.onSurface)
                }
            }
            Box(
                Modifier
                    .padding(start = 4.dp)
                    .size(36.dp)
                    .clip(CircleShape)
                    .background(if (canSend) AccentBlue else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.35f))
                    .clickable(enabled = canSend, onClick = onSend),
                contentAlignment = Alignment.Center,
            ) {
                IosGlyph(if (sending) IosIcon.Hourglass else IosIcon.ArrowUp, Modifier.size(18.dp), if (canSend) OnAccent else Color.White)
            }
        }
    }
}

@Composable
private fun ComposerTextField(
    value: String,
    onValueChange: (String) -> Unit,
    enabled: Boolean,
    onPasteImage: (() -> Boolean)?,
    modifier: Modifier = Modifier,
) {
    val textColor = MaterialTheme.colorScheme.onSurface.toArgb()
    val hintColor = MaterialTheme.colorScheme.onSurfaceVariant.toArgb()
    val textPx = with(LocalDensity.current) { 15.sp.toPx() }
    val minPx = with(LocalDensity.current) { 56.dp.roundToPx() }
    val insetPx = with(LocalDensity.current) { 4.dp.roundToPx() }
    val changeRef = rememberUpdatedState(onValueChange)
    val pasteRef = rememberUpdatedState(onPasteImage)
    AndroidView(
        modifier = modifier,
        factory = { context ->
            ComposerEditText(context).apply {
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                setTextColor(textColor)
                setHintTextColor(hintColor)
                setTextSize(TypedValue.COMPLEX_UNIT_PX, textPx)
                hint = "输入提示词"
                minimumHeight = minPx
                minLines = 2
                maxLines = 6
                isVerticalScrollBarEnabled = false
                gravity = Gravity.TOP or Gravity.START
                inputType = InputType.TYPE_CLASS_TEXT or
                    InputType.TYPE_TEXT_FLAG_MULTI_LINE or
                    InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                setPadding(0, insetPx, 0, insetPx)
                setText(value)
                onChange = { changeRef.value(it) }
                onImagePaste = { pasteRef.value?.invoke() == true }
                addTextChangedListener(object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
                    override fun afterTextChanged(s: android.text.Editable?) {
                        if (applying) return
                        onChange(s?.toString().orEmpty())
                    }
                })
            }
        },
        update = { view ->
            view.setTextColor(textColor)
            view.setHintTextColor(hintColor)
            view.setTextSize(TypedValue.COMPLEX_UNIT_PX, textPx)
            view.minimumHeight = minPx
            view.setPadding(0, insetPx, 0, insetPx)
            view.onChange = { changeRef.value(it) }
            view.onImagePaste = { pasteRef.value?.invoke() == true }
            view.isFocusable = enabled
            view.isFocusableInTouchMode = enabled
            view.isCursorVisible = enabled
            view.isLongClickable = enabled
            val editing = view.editableText
            val composing = editing != null && BaseInputConnection.getComposingSpanStart(editing) >= 0
            if (!composing && view.text?.toString() != value) {
                view.applying = true
                view.setText(value)
                view.setSelection(view.text?.length ?: 0)
                view.applying = false
            }
        },
    )
}

private class ComposerEditText(context: android.content.Context) : EditText(context) {
    var applying = false
    var onChange: (String) -> Unit = {}
    var onImagePaste: () -> Boolean = { false }

    override fun onTextContextMenuItem(id: Int): Boolean {
        if ((id == android.R.id.paste || id == android.R.id.pasteAsPlainText) && onImagePaste()) return true
        return super.onTextContextMenuItem(id)
    }
}

@Composable
fun UnreadBadge(count: Int) {
    val label = unreadBadgeText(count) ?: return
    Box(
        Modifier
            .heightIn(min = 18.dp)
            .clip(RoundedCornerShape(50))
            .background(StatusRed)
            .padding(horizontal = 5.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(label, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
fun SwipeActionRow(
    leading: SwipeAction? = null,
    trailing: List<SwipeAction> = emptyList(),
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val offset = remember { Animatable(0f) }
    val actionW = 88.dp
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(0.dp))) {
        Row(Modifier.matchParentSize()) {
            if (leading != null) {
                Box(
                    Modifier.width(actionW).fillMaxHeight().background(leading.color).clickable {
                        scope.launch { offset.animateTo(0f, tween(160)) }
                        leading.onClick()
                    },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(leading.label, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
            Spacer(Modifier.weight(1f))
            trailing.forEach { action ->
                Box(
                    Modifier.width(actionW).fillMaxHeight().background(action.color).clickable {
                        scope.launch { offset.animateTo(0f, tween(160)) }
                        action.onClick()
                    },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(action.label, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
        Box(
            Modifier
                .offset { IntOffset(offset.value.roundToInt(), 0) }
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surface)
                .pointerInput(leading, trailing) {
                    val wPx = actionW.toPx()
                    val min = if (trailing.isNotEmpty()) -wPx * trailing.size else 0f
                    val max = if (leading != null) wPx else 0f
                    detectHorizontalDragGestures(
                        onDragEnd = {
                            scope.launch {
                                val fullSwipe = trailing.isNotEmpty() && offset.value <= min + 12f
                                if (fullSwipe) {
                                    trailing.last().onClick()
                                    offset.animateTo(0f, tween(160))
                                    return@launch
                                }
                                val target = when {
                                    offset.value > wPx / 2f -> max
                                    offset.value < -wPx / 2f -> min
                                    else -> 0f
                                }
                                offset.animateTo(target, tween(160))
                            }
                        },
                    ) { change, drag ->
                        change.consume()
                        scope.launch { offset.snapTo((offset.value + drag).coerceIn(min, max)) }
                    }
                },
        ) { content() }
    }
}

private data class DetailBarItem(
    val title: String,
    val icon: IosIcon,
    val tint: Color,
    val onClick: () -> Unit,
)

@Composable
fun DetailActionBar(
    copy: () -> Unit,
    copied: Boolean,
    chat: (() -> Unit)? = null,
    cancel: (() -> Unit)? = null,
    unread: (() -> Unit)?,
    hide: (() -> Unit)?,
    hideTitle: String,
) {
    val ink = MaterialTheme.colorScheme.onSurface
    val items = buildList {
        add(DetailBarItem(if (copied) "已复制" else "复制正文", if (copied) IosIcon.Check else IosIcon.Copy, ink, copy))
        if (chat != null) add(DetailBarItem("对话记录", IosIcon.Chat, ink, chat))
        if (cancel != null) add(DetailBarItem("取消任务", IosIcon.Cancel, StatusRed, cancel))
        if (unread != null) add(DetailBarItem("标为未读", IosIcon.Unread, ink, unread))
        if (hide != null) add(DetailBarItem(hideTitle, if (hideTitle == "取消隐藏") IosIcon.Eye else IosIcon.EyeSlash, ink, hide))
    }
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(LocalIosFill.current)
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp))
            .padding(4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items.forEachIndexed { index, item ->
            if (index > 0) {
                Box(Modifier.width(1.dp).height(28.dp).background(MaterialTheme.colorScheme.outline))
            }
            Column(
                Modifier.weight(1f).heightIn(min = 52.dp).clickable(onClick = item.onClick),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                IosGlyph(item.icon, Modifier.size(22.dp), item.tint)
                Spacer(Modifier.height(5.dp))
                Text(item.title, color = item.tint, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
    }
}

@Composable
fun IosGlyph(icon: IosIcon, modifier: Modifier = Modifier, tint: Color = Color.Unspecified) {
    val c = if (tint == Color.Unspecified) MaterialTheme.colorScheme.onSurface else tint
    Canvas(modifier) {
        val stroke = Stroke(width = size.minDimension * 0.08f, cap = StrokeCap.Round)
        val w = size.width
        val h = size.height
        when (icon) {
            IosIcon.Mic -> {
                drawRoundRect(
                    color = c,
                    topLeft = androidx.compose.ui.geometry.Offset(w * 0.36f, h * 0.12f),
                    size = androidx.compose.ui.geometry.Size(w * 0.28f, h * 0.46f),
                    cornerRadius = androidx.compose.ui.geometry.CornerRadius(w * 0.14f, w * 0.14f),
                )
                drawArc(
                    color = c,
                    startAngle = 20f,
                    sweepAngle = 140f,
                    useCenter = false,
                    topLeft = androidx.compose.ui.geometry.Offset(w * 0.22f, h * 0.28f),
                    size = androidx.compose.ui.geometry.Size(w * 0.56f, h * 0.42f),
                    style = stroke,
                )
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.70f), androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.82f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.34f, h * 0.84f), androidx.compose.ui.geometry.Offset(w * 0.66f, h * 0.84f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
            IosIcon.Stop -> {
                drawRoundRect(
                    color = c,
                    topLeft = androidx.compose.ui.geometry.Offset(w * 0.28f, h * 0.28f),
                    size = androidx.compose.ui.geometry.Size(w * 0.44f, h * 0.44f),
                    cornerRadius = androidx.compose.ui.geometry.CornerRadius(w * 0.06f, w * 0.06f),
                )
            }
            IosIcon.ArrowUp -> {
                val path = Path().apply {
                    moveTo(w * 0.5f, h * 0.22f)
                    lineTo(w * 0.22f, h * 0.52f)
                    moveTo(w * 0.5f, h * 0.22f)
                    lineTo(w * 0.78f, h * 0.52f)
                    moveTo(w * 0.5f, h * 0.22f)
                    lineTo(w * 0.5f, h * 0.78f)
                }
                drawPath(path, c, style = stroke)
            }
            IosIcon.Copy -> {
                drawRoundRect(c, androidx.compose.ui.geometry.Offset(w * 0.32f, h * 0.18f), androidx.compose.ui.geometry.Size(w * 0.46f, h * 0.52f), androidx.compose.ui.geometry.CornerRadius(w * 0.06f), style = stroke)
                drawRoundRect(c, androidx.compose.ui.geometry.Offset(w * 0.18f, h * 0.32f), androidx.compose.ui.geometry.Size(w * 0.46f, h * 0.52f), androidx.compose.ui.geometry.CornerRadius(w * 0.06f), style = stroke)
            }
            IosIcon.Unread -> {
                drawRoundRect(c, androidx.compose.ui.geometry.Offset(w * 0.16f, h * 0.28f), androidx.compose.ui.geometry.Size(w * 0.68f, h * 0.46f), androidx.compose.ui.geometry.CornerRadius(w * 0.08f), style = stroke)
                val flap = Path().apply {
                    moveTo(w * 0.16f, h * 0.32f)
                    lineTo(w * 0.5f, h * 0.54f)
                    lineTo(w * 0.84f, h * 0.32f)
                }
                drawPath(flap, c, style = stroke)
                drawCircle(c, radius = w * 0.08f, center = androidx.compose.ui.geometry.Offset(w * 0.78f, h * 0.24f))
            }
            IosIcon.Eye -> {
                drawArc(c, 200f, 140f, false, androidx.compose.ui.geometry.Offset(w * 0.12f, h * 0.28f), androidx.compose.ui.geometry.Size(w * 0.76f, h * 0.44f), style = stroke)
                drawArc(c, 20f, 140f, false, androidx.compose.ui.geometry.Offset(w * 0.12f, h * 0.28f), androidx.compose.ui.geometry.Size(w * 0.76f, h * 0.44f), style = stroke)
                drawCircle(c, radius = w * 0.1f, center = androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f))
            }
            IosIcon.EyeSlash -> {
                drawArc(c, 200f, 140f, false, androidx.compose.ui.geometry.Offset(w * 0.12f, h * 0.28f), androidx.compose.ui.geometry.Size(w * 0.76f, h * 0.44f), style = stroke)
                drawArc(c, 20f, 140f, false, androidx.compose.ui.geometry.Offset(w * 0.12f, h * 0.28f), androidx.compose.ui.geometry.Size(w * 0.76f, h * 0.44f), style = stroke)
                drawCircle(c, radius = w * 0.1f, center = androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f))
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.18f, h * 0.82f), androidx.compose.ui.geometry.Offset(w * 0.82f, h * 0.18f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
            IosIcon.Hourglass -> {
                val hs = Stroke(width = stroke.width, cap = StrokeCap.Round, join = StrokeJoin.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.28f, h * 0.16f), androidx.compose.ui.geometry.Offset(w * 0.72f, h * 0.16f), strokeWidth = hs.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.28f, h * 0.84f), androidx.compose.ui.geometry.Offset(w * 0.72f, h * 0.84f), strokeWidth = hs.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.32f, h * 0.16f), androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f), strokeWidth = hs.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.68f, h * 0.16f), androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f), strokeWidth = hs.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.32f, h * 0.84f), androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f), strokeWidth = hs.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.68f, h * 0.84f), androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f), strokeWidth = hs.width, cap = StrokeCap.Round)
            }
            IosIcon.Check -> {
                val path = Path().apply {
                    moveTo(w * 0.22f, h * 0.52f)
                    lineTo(w * 0.42f, h * 0.72f)
                    lineTo(w * 0.78f, h * 0.28f)
                }
                drawPath(path, c, style = stroke)
            }
            IosIcon.Paperclip -> {
                val clip = Path().apply {
                    moveTo(w * 0.62f, h * 0.28f)
                    cubicTo(w * 0.78f, h * 0.28f, w * 0.86f, h * 0.42f, w * 0.78f, h * 0.58f)
                    lineTo(w * 0.42f, h * 0.86f)
                    cubicTo(w * 0.28f, h * 0.98f, w * 0.12f, h * 0.86f, w * 0.16f, h * 0.70f)
                    lineTo(w * 0.52f, h * 0.34f)
                    cubicTo(w * 0.60f, h * 0.24f, w * 0.74f, h * 0.30f, w * 0.70f, h * 0.42f)
                    lineTo(w * 0.40f, h * 0.72f)
                }
                drawPath(clip, c, style = stroke)
            }
            IosIcon.Chat -> {
                drawRoundRect(
                    c,
                    androidx.compose.ui.geometry.Offset(w * 0.16f, h * 0.20f),
                    androidx.compose.ui.geometry.Size(w * 0.68f, h * 0.46f),
                    androidx.compose.ui.geometry.CornerRadius(w * 0.12f),
                    style = stroke,
                )
                val tail = Path().apply {
                    moveTo(w * 0.30f, h * 0.66f)
                    lineTo(w * 0.28f, h * 0.84f)
                    lineTo(w * 0.48f, h * 0.66f)
                }
                drawPath(tail, c, style = stroke)
            }
            IosIcon.Cancel -> {
                drawCircle(c, radius = w * 0.32f, center = androidx.compose.ui.geometry.Offset(w * 0.5f, h * 0.5f), style = stroke)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.36f, h * 0.36f), androidx.compose.ui.geometry.Offset(w * 0.64f, h * 0.64f), strokeWidth = stroke.width, cap = StrokeCap.Round)
                drawLine(c, androidx.compose.ui.geometry.Offset(w * 0.64f, h * 0.36f), androidx.compose.ui.geometry.Offset(w * 0.36f, h * 0.64f), strokeWidth = stroke.width, cap = StrokeCap.Round)
            }
            IosIcon.Photo -> {
                drawRoundRect(
                    c,
                    androidx.compose.ui.geometry.Offset(w * 0.14f, h * 0.22f),
                    androidx.compose.ui.geometry.Size(w * 0.72f, h * 0.56f),
                    androidx.compose.ui.geometry.CornerRadius(w * 0.08f),
                    style = stroke,
                )
                drawCircle(c, radius = w * 0.08f, center = androidx.compose.ui.geometry.Offset(w * 0.34f, h * 0.40f))
                val mountain = Path().apply {
                    moveTo(w * 0.22f, h * 0.68f)
                    lineTo(w * 0.42f, h * 0.48f)
                    lineTo(w * 0.56f, h * 0.60f)
                    lineTo(w * 0.70f, h * 0.44f)
                    lineTo(w * 0.82f, h * 0.68f)
                }
                drawPath(mountain, c, style = stroke)
            }
        }
    }
}
