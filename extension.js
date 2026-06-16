"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const vscode_1 = require("vscode");
const child_process_1 = require("child_process");
const process_1 = require("process");
function activate(ctx) {
    let controller = new CodeFlowController();
    ctx.subscriptions.push(controller);
}
exports.activate = activate;
const DEBUG = false;
class CodeFlowController {
    constructor() {
        this.backgroundPaused = false;
        this.changesSinceLastUpdate = 0;
        this.minSpeed = 0;
        this.speed = this.minSpeed;
        this.status = 0 /* Off */;
        this.paused = false;
        this.minVolume = 0;
        this.maxVolume = 0;
        if (this.statusBarItem == null) {
            this.statusBarItem = vscode_1.window.createStatusBarItem(vscode_1.StatusBarAlignment.Left);
            this.updateStatusBar();
            this.statusBarItem.show();
        }
        if (process_1.platform === 'win32') {
            // chdir to run our custom volume controlling command
            process.chdir(__dirname);
        }
        let subscriptions = [];
        subscriptions.push(vscode_1.commands.registerCommand('codeflow.stop', this.stop, this));
        subscriptions.push(vscode_1.commands.registerCommand('codeflow.start', this.start, this));
        subscriptions.push(vscode_1.window.onDidChangeWindowState(this.onDidChangeWindowState, this));
        // create a combined disposable from both event subscriptions
        this.disposable = vscode_1.Disposable.from(...subscriptions);
    }
    onDidChangeWindowState(newState) {
        const { backgroundPauseMins, backgroundPauseEnabled, } = vscode_1.workspace.getConfiguration('codeflow');
        if (backgroundPauseEnabled === false) {
            return;
        }
        // 1. If playing and not focused, start background pause timer
        // 2. If background paused and refocused, restart adjusting volume
        // 3. If refocused and not background paused then background kill pause timer
        if (this.status === 1 /* On */ && newState.focused === false) {
            this.backgroundPauseTimeout = setTimeout(() => {
                this.stop();
                this.backgroundPaused = true;
            }, backgroundPauseMins * 1000 * 60);
        }
        else if (this.status === 0 /* Off */ &&
            newState.focused &&
            this.backgroundPaused) {
            this.start();
            this.backgroundPaused = false;
        }
        else if (this.status === 1 /* On */ && newState.focused) {
            clearTimeout(this.backgroundPauseTimeout);
            this.backgroundPauseTimeout = null;
            this.backgroundPaused = false;
        }
    }
    onTextChangeEvent(event) {
        const charsChanged = event.contentChanges.reduce((acc, contentChanges) => {
            const { rangeLength } = contentChanges;
            const changes = rangeLength === 0 ? 1 : rangeLength;
            return acc + changes;
        }, 0);
        this.changesSinceLastUpdate += charsChanged;
    }
    volumeFromSpeed(volume) {
        // speed range
        const minS = this.minSpeed;
        const maxS = 15; // TODO: Should this be hard coded?
        // volume range
        // log 0 is -Inf, which 0 is greater then
        const minV = Math.max(Math.log(this.minVolume), 0);
        const maxV = Math.max(Math.log(this.maxVolume), 0);
        // calculate adjustment factor
        const scale = (maxV - minV) / (maxS - minS);
        const volumeScaled = Math.round(Math.exp(minV + scale * (volume - minS)));
        // Prevent the volume from jumping over 20% in one update
        const volumeDiff = this.maxVolume - this.minVolume;
        const currentVolume = this.getSystemVolume();
        const volume20Higher = Math.round(currentVolume + volumeDiff * 0.2);
        const newVolume = Math.min(volumeScaled, volume20Higher);
        // The result can be beyond the maxV if the value is beyond the maxS
        return Math.min(newVolume, this.maxVolume);
    }
    getSystemVolume() {
        let getSystemVolumeScript;
        switch (process_1.platform) {
            case 'darwin': {
                getSystemVolumeScript =
                    "osascript -e 'output volume of (get volume settings)'";
                break;
            }
            case 'linux': {
                getSystemVolumeScript =
                    "amixer -M get Master | awk '$0~/%/{print $4; exit;}' | tr -d '[]%'";
                break;
            }
            case 'win32': {
                getSystemVolumeScript = `.\\winVolume.exe`;
                break;
            }
            default: {
                console.log('codeflow is not supported on this platform!');
                return 0;
            }
        }
        const currentVolume = child_process_1.execSync(getSystemVolumeScript).toString();
        return parseInt(currentVolume, 10);
    }
    setSystemVolume(volume) {
        let setSystemVolumeScript;
        switch (process.platform) {
            case 'darwin': {
                setSystemVolumeScript = `osascript -e 'set volume output volume ${volume}'`;
                break;
            }
            case 'linux': {
                setSystemVolumeScript = `amixer -M sset Master ${volume}%`;
                break;
            }
            case 'win32': {
                setSystemVolumeScript = `.\\winVolume.exe ${volume}`;
                break;
            }
            default: {
                console.log('codeflow is not supported on this platform!');
                return;
            }
        }
        child_process_1.execSync(setSystemVolumeScript);
    }
    updateVelocity() {
        const { minSpeed } = this;
        if (this.paused) {
            return;
        }
        const { volumeUpdateInterval } = vscode_1.workspace.getConfiguration('codeflow');
        const nonZeroVolumeUpdateInterval = Math.max(volumeUpdateInterval, 1);
        const velocity = (this.changesSinceLastUpdate - this.speed) / nonZeroVolumeUpdateInterval;
        const newSpeed = this.speed + velocity;
        this.speed = Math.max(newSpeed, minSpeed);
        this.changesSinceLastUpdate = 0;
        const volume = this.volumeFromSpeed(this.speed);
        this.setSystemVolume(volume);
        this.updateStatusBar(volume);
    }
    stop() {
        this.status = 0 /* Off */;
        clearInterval(this.velocityUpdateTimer);
        this.textChangeListener.dispose();
        this.startTaskListener.dispose();
        this.finishedTaskListener.dispose();
        this.startDebugListener.dispose();
        this.finishedDebugListener.dispose();
        this.speed = this.minSpeed;
        this.updateStatusBar();
    }
    start() {
        const { volumeUpdateInterval, volumeRange } = vscode_1.workspace.getConfiguration('codeflow');
        const nonZeroVolumeUpdateInterval = Math.max(volumeUpdateInterval, 1);
        const systemVolume = this.getSystemVolume();
        this.minVolume = Math.max(systemVolume - volumeRange, 0);
        this.maxVolume = Math.min(systemVolume + volumeRange, 100);
        this.status = 1 /* On */;
        this.velocityUpdateTimer = setInterval(this.updateVelocity.bind(this), nonZeroVolumeUpdateInterval * 1000);
        this.textChangeListener = vscode_1.workspace.onDidChangeTextDocument(this.onTextChangeEvent, this);
        this.startTaskListener = vscode_1.tasks.onDidStartTask(this.pauseVolumeChange, this);
        this.startDebugListener = vscode_1.debug.onDidStartDebugSession(this.pauseVolumeChange, this);
        this.finishedTaskListener = vscode_1.tasks.onDidEndTask(this.unpauseVolumeChange, this);
        this.finishedDebugListener = vscode_1.debug.onDidTerminateDebugSession(this.unpauseVolumeChange, this);
        this.updateStatusBar(this.getSystemVolume());
    }
    pauseVolumeChange() {
        this.paused = true;
    }
    unpauseVolumeChange() {
        this.paused = false;
    }
    updateStatusBar(volume) {
        let statusBarStartText = `$(dashboard)`;
        if (DEBUG) {
            const speedOneSig = Math.round(this.speed * 10) / 10;
            statusBarStartText = `$(dashboard) ${speedOneSig} `;
        }
        let statusBarEndText = `$(mute)`;
        if (this.status === 1 /* On */) {
            this.statusBarItem.tooltip = 'Stop codeflow';
            this.statusBarItem.command = 'codeflow.stop';
            const newVolume = volume == null ? this.getSystemVolume() : volume;
            statusBarEndText = `$(unmute) ${newVolume}`;
        }
        else if (this.status === 0 /* Off */) {
            this.statusBarItem.tooltip = 'Start codeflow';
            this.statusBarItem.command = 'codeflow.start';
        }
        this.statusBarItem.text = `${statusBarStartText} ${statusBarEndText}`;
    }
    dispose() {
        const { disposable, statusBarItem, textChangeListener, startTaskListener, finishedTaskListener, startDebugListener, finishedDebugListener, } = this;
        disposable.dispose();
        statusBarItem.dispose();
        textChangeListener.dispose();
        startTaskListener.dispose();
        finishedTaskListener.dispose();
        startDebugListener.dispose();
        finishedDebugListener.dispose();
        clearInterval(this.velocityUpdateTimer);
        clearTimeout(this.backgroundPauseTimeout);
    }
}
//# sourceMappingURL=extension.js.map