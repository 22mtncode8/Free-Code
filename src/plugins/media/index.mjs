import { videoPlugin } from './video.mjs';
import { videoAiTools } from './video-ai.mjs';
import { speechPlugin, soundPlugin } from './audio.mjs';
import { animationPlugin, imagePlugin } from './graphics.mjs';
import { editTool, trimTool } from './editor.mjs';

export const plugins = [
  { ...videoPlugin, tools: [...videoPlugin.tools, trimTool, ...videoAiTools],
    instructions: videoPlugin.instructions + ' Для точного отрезка аудио или видео используй video.trim с началом и концом в секундах. Сравнение кадров по признакам — video.analyze. Только по прямому запросу на создание нового ролика из описания используй video.generate с английским prompt и новым путём MP4. Это медленная генерация на CPU без звука.' },
  animationPlugin, speechPlugin, soundPlugin,
  { ...imagePlugin, tools: [...imagePlugin.tools, editTool],
    instructions: imagePlugin.instructions + ' Use image.edit for crop, resize, background removal or PNG export from a project image. Always choose a new output path.' },
];
