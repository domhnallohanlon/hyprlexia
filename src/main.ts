import { App, Modal, Notice, Plugin, PluginSettingTab, Setting, setIcon, Scope, MarkdownView } from 'obsidian';

// 1. UPDATED SETTINGS INTERFACE
interface SpeedReaderSettings {
	defaultWpm: number;
	showRibbonIcon: boolean;
	devMode: boolean;
	stats: {
		totalWordsRead: number;
		articlesRead: number;
		totalWpmSum: number; // For average calculation
		sessionsCount: number;
	};
}

const DEFAULT_SETTINGS: SpeedReaderSettings = {
	defaultWpm: 300,
	showRibbonIcon: true,
	devMode: false,
	stats: {
		totalWordsRead: 0,
		articlesRead: 0,
		totalWpmSum: 0,
		sessionsCount: 0
	}
}

export default class SpeedReaderPlugin extends Plugin {
	settings: SpeedReaderSettings;
	ribbonIconEl: HTMLElement | null = null;

	async onload() {
		await this.loadSettings();
		this.devLog("Initializing Plugin...");

		this.addSettingTab(new SpeedReaderSettingTab(this.app, this));
		this.refreshRibbonIcon();

		this.addCommand({
			id: 'open-speed-reader',
			name: 'Open Speed Reader',
			callback: () => this.runSpeedReader()
		});
	}

	devLog(message: string) {
		if (this.settings.devMode) {
			console.log(`[SpeedReader Dev] ${message}`);
		}
	}

	refreshRibbonIcon() {
		if (this.settings.showRibbonIcon) {
			if (!this.ribbonIconEl) {
				this.ribbonIconEl = this.addRibbonIcon('book-open', 'Speed Reader', () => this.runSpeedReader());
				this.devLog("Ribbon icon enabled.");
			}
		} else {
			if (this.ribbonIconEl) {
				this.ribbonIconEl.remove();
				this.ribbonIconEl = null;
				this.devLog("Ribbon icon removed.");
			}
		}
	}

	runSpeedReader() {
		const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!activeView) {
			new Notice("Open a note first!");
			return;
		}

		const text = activeView.editor.getSelection() || activeView.editor.getValue();
		if (text && text.trim().length > 0) {
			this.devLog("Opening Modal with content.");
			new SpeedReaderModal(this.app, text, this).open();
		} else {
			new Notice("No text found!");
		}
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

// 2. MODAL WITH STATS & KEY LOGGING
class SpeedReaderModal extends Modal {
	words: string[];
	index: number = 0;
	interval: NodeJS.Timeout | null = null;
	wpm: number;
	plugin: SpeedReaderPlugin;
	
	wordDisplay: HTMLElement;
	slider: HTMLInputElement;
	sliderLabel: HTMLElement;
	playPauseBtn: HTMLElement;
	progressBar: HTMLElement;

	constructor(app: App, text: string, plugin: SpeedReaderPlugin) {
		super(app);
		this.plugin = plugin;
		this.wpm = plugin.settings.defaultWpm;
		
		let cleanedText = text
			.replace(/!\[\[.*?\]\]/g, '')
			.replace(/!\[.*?\]\(.*?\)/g, '')
			.replace(/—/g, '— ')
			.replace(/\[\[(?:.*\|)?(.*?)\]\]/g, '$1') 
			.replace(/\[(.*?)\]\(.*?\)/g, '$1')
			.replace(/(?:https?|ftp):\/\/[\s\n\r[\]{}|\\^`"<>]+/g, '')
			.replace(/[#*_~`]/g, '');

		this.words = cleanedText.split(/\s+/).filter(word => word.length > 0);
		
		// KEYBOARD SCOPE
		this.scope = new Scope(this.app.scope);
		
		const logKey = (key: string) => this.plugin.devLog(`Key Pressed: ${key}`);

		this.scope.register([], ' ', (evt) => { evt.preventDefault(); logKey('Space'); this.togglePlay(); });
		this.scope.register([], 'ArrowUp', (evt) => { evt.preventDefault(); logKey('Up'); this.adjustWpm(25); });
		this.scope.register([], 'ArrowDown', (evt) => { evt.preventDefault(); logKey('Down'); this.adjustWpm(-25); });
		this.scope.register([], 'ArrowLeft', (evt) => { evt.preventDefault(); logKey('Left'); this.jumpWords(-10); });
		this.scope.register([], 'ArrowRight', (evt) => { evt.preventDefault(); logKey('Right'); this.jumpWords(5); });
		
		// Explicitly Fix ESCAPE
		this.scope.register([], 'Escape', (evt) => { 
			logKey('Escape');
			this.close(); 
		});
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		if (this.modalEl.parentElement) {
			(this.modalEl.parentElement as HTMLElement).style.backgroundColor = "rgba(0, 0, 0, 0.98)";
		}
		this.modalEl.style.width = "900px";

		this.wordDisplay = contentEl.createEl("div", {
			attr: { style: "font-size: 84px; text-align: center; margin: 120px 0; font-weight: bold; color: white; white-space: nowrap; overflow: hidden;" }
		});

		this.displayCurrentWord();

		const progressContainer = contentEl.createEl("div", { 
			attr: { style: "width: 100%; height: 4px; background: #333; margin-bottom: 40px;" } 
		});
		this.progressBar = progressContainer.createEl("div", { 
			attr: { style: "width: 0%; height: 100%; background: var(--text-accent);" } 
		});

		const controlContainer = contentEl.createEl("div", {
			attr: { style: "display: flex; flex-direction: column; align-items: center; gap: 20px; opacity: 0.6;" }
		});

		this.sliderLabel = controlContainer.createEl("div", { text: `${this.wpm} WPM` });
		this.slider = controlContainer.createEl("input", {
			attr: { type: "range", min: "100", max: "1000", step: "25", value: this.wpm.toString(), style: "width: 300px;" }
		});

		const btnGroup = controlContainer.createEl("div", { attr: { style: "display: flex; gap: 30px;" } });
		this.playPauseBtn = btnGroup.createEl("button", { attr: { style: "width: 50px; height: 50px; border-radius: 50%;" } });
		setIcon(this.playPauseBtn, "play");

		this.slider.oninput = (e) => {
			this.wpm = parseInt((e.target as HTMLInputElement).value);
			this.updateUi();
			if (this.interval) { this.stopReading(); this.startReading(); }
		};

		this.playPauseBtn.onclick = () => this.togglePlay();
	}

	displayCurrentWord() {
		const word = this.words[this.index] || "";
		if (!word) return;
		const pivotIndex = Math.floor(word.length / 2);
		this.wordDisplay.empty();
		this.wordDisplay.createSpan({ text: word.substring(0, pivotIndex) });
		this.wordDisplay.createSpan({ text: word.substring(pivotIndex, pivotIndex + 1), attr: { style: "color: var(--text-accent);" } });
		this.wordDisplay.createSpan({ text: word.substring(pivotIndex + 1) });
	}

	jumpWords(offset: number) {
		this.index = Math.min(Math.max(this.index + offset, 0), this.words.length - 1);
		this.displayCurrentWord();
		this.updateUi();
	}

	adjustWpm(delta: number) {
		this.wpm = Math.min(Math.max(this.wpm + delta, 100), 1000);
		this.updateUi();
		if (this.interval) { this.stopReading(); this.startReading(); }
	}

	updateUi() {
		if (this.sliderLabel) this.sliderLabel.setText(`${this.wpm} WPM`);
		if (this.slider) this.slider.value = this.wpm.toString();
		if (this.progressBar) this.progressBar.style.width = `${(this.index / this.words.length) * 100}%`;
	}

	togglePlay() {
		if (this.interval) { this.stopReading(); setIcon(this.playPauseBtn, "play"); }
		else { this.startReading(); setIcon(this.playPauseBtn, "pause"); }
	}

	startReading() {
		const msPerWord = 60000 / this.wpm;
		this.interval = setInterval(() => {
			if (this.index < this.words.length) {
				this.displayCurrentWord();
				this.index++;
				this.updateUi();
			} else {
				this.stopReading();
				setIcon(this.playPauseBtn, "play");
			}
		}, msPerWord);
	}

	stopReading() {
		if (this.interval) { clearInterval(this.interval); this.interval = null; }
	}

	async onClose() {
		this.stopReading();
		this.plugin.devLog(`Closed Modal. Words read: ${this.index}`);
		
		// RECORD STATS
		if (this.index > 0) {
			this.plugin.settings.stats.totalWordsRead += this.index;
			this.plugin.settings.stats.articlesRead += 1;
			this.plugin.settings.stats.totalWpmSum += this.wpm;
			this.plugin.settings.stats.sessionsCount += 1;
			await this.plugin.saveSettings();
		}
		
		this.contentEl.empty();
	}
}

// 3. ENHANCED SETTINGS TAB
class SpeedReaderSettingTab extends PluginSettingTab {
	plugin: SpeedReaderPlugin;

	constructor(app: App, plugin: SpeedReaderPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl('h2', { text: 'General Settings' });

		new Setting(containerEl)
			.setName('Default WPM')
			.addSlider(slider => slider
				.setLimits(100, 1000, 25)
				.setValue(this.plugin.settings.defaultWpm)
				.onChange(async (v) => { this.plugin.settings.defaultWpm = v; await this.plugin.saveSettings(); }));

		new Setting(containerEl)
			.setName('Show Sidebar Icon')
			.setDesc('Toggle the "Book" icon in the left ribbon.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showRibbonIcon)
				.onChange(async (v) => {
					this.plugin.settings.showRibbonIcon = v;
					await this.plugin.saveSettings();
					this.plugin.refreshRibbonIcon();
				}));

		containerEl.createEl('h2', { text: 'Developer Tools' });

		new Setting(containerEl)
			.setName('Dev Mode')
			.setDesc('Enable verbose console logging (useful for debugging keyboard listeners).')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.devMode)
				.onChange(async (v) => {
					this.plugin.settings.devMode = v;
					await this.plugin.saveSettings();
				}));

		containerEl.createEl('h2', { text: 'Reading Stats' });
		const s = this.plugin.settings.stats;
		const avg = s.sessionsCount > 0 ? Math.round(s.totalWpmSum / s.sessionsCount) : 0;

		containerEl.createDiv({ text: `📚 Total Words Read: ${s.totalWordsRead}` });
		containerEl.createDiv({ text: `📄 Articles Consumed: ${s.articlesRead}` });
		containerEl.createDiv({ text: `⚡ Average Speed: ${avg} WPM` });

		new Setting(containerEl)
			.addButton(btn => btn
				.setButtonText("Reset Stats")
				.setWarning()
				.onClick(async () => {
					this.plugin.settings.stats = { totalWordsRead: 0, articlesRead: 0, totalWpmSum: 0, sessionsCount: 0 };
					await this.plugin.saveSettings();
					this.display();
				}));
	}
}